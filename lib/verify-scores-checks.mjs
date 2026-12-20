// lib/verify-scores-checks.mjs — pure check functions behind scripts/gates/verify-scores.mjs (no env, no network).
// The script does the (read-only) I/O; these replay every signal_scores row with the same pure core/ functions the
// scorer uses (spec §5, §7, §10).
//
// Rulings: excluded rows are operator decisions, so their status is not replayed, but numbers they carry must equal a
// fresh scoreSignal result (an honest would-be P&L), and a pre-resolution exclusion (legs []) must carry the
// empty-legs hash and no money. A live row whose stored resolution no longer matches gamma fails with
// "resolution changed — correction needed". Superseded rows are only checked for self-consistency (their parent's
// resolution differing from gamma is why they were corrected). Awaiting (closed > 7 days, not settled) is AMBER, never
// a failure. Numbers come back from PostgREST `numeric` as strings or numbers: compared with Number() and 1e-6.
// A live row whose gamma metadata changed (closedTime / uma or resolution status / outcomes string form) while the
// OUTCOME is identical (same legs in order, each leg's won, the row status, every money column) is AMBER "metadata
// changed, outcome identical", not a failure. Exclusion is per signal (F1): an anchor-basis row of a signal that later
// qualified is history; an anchor-basis exclusion whose qualified live row is not excluded is a failure.

import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/edges/detect.js';
import { parseGammaTime } from '../core/calibration/sample.js';
import { qualifyingEvent, scoreSignal, awaitingResolution } from '../core/record/score.js';
import { isDeepStrictEqual } from 'node:util';
import { toRow, scoreKey } from './record-store.mjs';
import { selectCandidates } from './score-run.mjs';
import { buildDisplay } from './record-display.mjs';

const TOL = 1e-6;
export const UNSCORED_MAX_MS = 24 * 3_600_000; // ruling R7: 24 h after the newest leg closedTime
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const EMPTY_LEGS_SHA256 = sha256(canonicalJson([]));
const NUM_COLS = ['shares', 'cost', 'fees', 'paid', 'pnl', 'ret'];
const BOOL_COLS = ['promised_met', 'won'];
const MONEY_COLS = [...NUM_COLS, ...BOOL_COLS];

const label = (row) => `${scoreKey(row.kind, row.signal_id, row.basis)} #${row.id}`;
const numEq = (a, b) => (a == null || b == null ? a == null && b == null : Math.abs(Number(a) - Number(b)) <= TOL);
const boolEq = (a, b) => (a ?? null) === (b ?? null);

/** Leg market ids of a payload (edge legs or the one calibration market), as strings. */
export function legMarketIds(kind, payload) {
  const ids = kind === 'calibration' ? [payload?.marketId] : (payload?.legs ?? []).map((l) => l?.marketId);
  return ids.filter((v) => v != null && v !== '').map(String);
}

/**
 * Replay one signal_scores row against gamma.
 * @param {any} row full signal_scores row
 * @param {object|null|undefined} payload the event payload at row.event_seq (null = event not found)
 * @param {Map<string, object>} marketsById gamma closed markets by id (absent = not closed)
 * @param {{superseded?: boolean}} [opts] superseded rows: self-consistency only, no gamma replay
 * @returns {{failures: string[], amber: string[]}}
 */
export function checkScoreRow(row, payload, marketsById, { superseded = false } = {}) {
  const failures = [];
  const amber = [];
  const fail = (m) => failures.push(`${label(row)}: ${m}`);
  const legs = row.legs;
  if (!Array.isArray(legs)) { fail('legs is not an array'); return { failures, amber }; }

  // the stored hash must be the hash of the stored legs (every row, live or superseded)
  const selfHash = sha256(canonicalJson(legs));
  if (row.resolution_sha256 !== selfHash) {
    fail(legs.length === 0
      ? `pre-resolution exclusion: resolution_sha256 ${row.resolution_sha256} != empty-legs hash ${EMPTY_LEGS_SHA256}`
      : `resolution_sha256 ${row.resolution_sha256} != sha256(canonicalJson(legs)) ${selfHash}`);
  }
  if (row.status === 'excluded' && !(typeof row.reason === 'string' && row.reason.trim())) fail('excluded row has no reason');
  if (row.status === 'excluded' && legs.length === 0) {
    for (const c of MONEY_COLS) if (row[c] != null) fail(`pre-resolution exclusion carries ${c}=${row[c]} (must be null)`);
    return { failures, amber };
  }
  if (superseded) return { failures, amber };
  if (payload == null || typeof payload !== 'object') { fail(`no opened/resized event at event_seq ${row.event_seq}`); return { failures, amber }; }

  let result;
  try { result = scoreSignal(row.kind, payload, marketsById); }
  catch (e) { fail(`replay threw: ${e?.message ?? e}`); return { failures, amber }; }
  if (result.status === 'open') {
    fail(`resolution changed — correction needed: stored ${row.status}, but gamma now has a leg not final`);
    return { failures, amber };
  }
  const exp = toRow({ kind: row.kind, signalId: row.signal_id, basis: row.basis, eventSeq: row.event_seq, result });
  if (result.resolutionSha256 !== row.resolution_sha256) {
    const sameOutcome = legs.length === result.legs.length
      && legs.every((l, i) => String(l?.marketId ?? '') === String(result.legs[i].marketId ?? '') && (l?.won ?? null) === (result.legs[i].won ?? null))
      && (row.status === 'excluded' || row.status === exp.status)
      && NUM_COLS.every((c) => numEq(row[c], exp[c])) && BOOL_COLS.every((c) => boolEq(row[c], exp[c]));
    if (sameOutcome) {
      amber.push(`${label(row)}: metadata changed, outcome identical (stored resolution ${row.resolution_sha256} != gamma now ${result.resolutionSha256})`);
    } else {
      fail(`resolution changed — correction needed: stored resolution ${row.resolution_sha256} != gamma now ${result.resolutionSha256} (replay ${result.status})`);
    }
    return { failures, amber };
  }

  if (row.status !== 'excluded') {
    if (row.status !== exp.status) fail(`status ${row.status} != replay ${exp.status}`);
    if ((row.reason ?? null) !== exp.reason) fail(`reason ${row.reason ?? null} != replay ${exp.reason}`);
  }
  for (const c of NUM_COLS) if (!numEq(row[c], exp[c])) fail(`${c} ${row[c] ?? null} != replay ${exp[c] ?? null}`);
  for (const c of BOOL_COLS) if (!boolEq(row[c], exp[c])) fail(`${c} ${row[c] ?? null} != replay ${exp[c] ?? null}`);
  return { failures, amber };
}

/**
 * The scored event really is the right one: `qualified` = the earliest counted opened/resized event;
 * `anchor` = the anchor seq (an anchor row of a signal that later qualified is history, not a failure).
 * @param {any} row @param {{seq:number, kind:string, payload:object}[]} events @param {number|null} [anchorSeq]
 */
export function checkQualifying(row, events, anchorSeq = null) {
  const failures = [];
  const fail = (m) => failures.push(`${label(row)}: ${m}`);
  const seq = Number(row.event_seq);
  const qe = qualifyingEvent([...(events ?? [])].sort((a, b) => a.seq - b.seq));
  if (row.basis === 'qualified') {
    if (!qe) fail(`basis qualified but no qualifying event in the log (event_seq ${seq})`);
    else if (qe.seq !== seq) fail(`event_seq ${seq} != qualifying seq ${qe.seq}`);
  } else if (row.basis === 'anchor') {
    if (anchorSeq == null) fail(`basis anchor but the signal has no anchor (event_seq ${seq})`);
    else if (Number(anchorSeq) !== seq) fail(`event_seq ${seq} != anchor seq ${anchorSeq}`);
  } else fail(`unknown basis ${row.basis}`);
  return { failures };
}

/**
 * Exclusion is per signal (F1): a live anchor-basis exclusion whose signal has a live qualified row that is NOT excluded
 * is a failure (the scorer carries the exclusion; a missing qualified row is the scorer's next write, not a failure).
 * @param {Map<string, any>} tails chain tails keyed by scoreKey
 */
export function checkExclusionCarried(tails) {
  const failures = [];
  for (const r of tails.values()) {
    if (r.basis !== 'anchor' || r.status !== 'excluded') continue;
    const q = tails.get(scoreKey(r.kind, r.signal_id, 'qualified'));
    if (q && q.status !== 'excluded') {
      failures.push(`${label(q)}: anchor-basis exclusion #${r.id} (${r.reason ?? 'no reason'}) exists but the qualified live row is not excluded (${q.status})`);
    }
  }
  return { failures };
}

/**
 * Candidates (no live row for their basis, or a pending exclusion) with their replay against gamma. Compute once and
 * pass to checkUnscored + awaitingList. A leg without a marketId is a failure (it would otherwise stay open forever).
 * @param {any[]} logs readSignalLogs output @param {Map<string, any>} live readLiveScores-shaped map
 * @param {Map<string, object>} marketsById @param {number} nowMs
 * The dev schema-probe fixture (R14) is skipped by selectCandidates and named in `notes`.
 * @returns {{failures: string[], notes: string[], out: {c:any, key:string, ids:string[], result:any, awaiting:boolean}[]}}
 */
export function evaluateCandidates(logs, live, marketsById, nowMs) {
  const sel = selectCandidates(logs, live);
  const failures = sel.bad.map((b) => `log ${b}`);
  const notes = sel.fixtures.length ? [`${sel.fixtures.length} schema-probe test fixture skipped (${sel.fixtures.join(', ')})`] : [];
  const out = [];
  for (const c of sel.candidates) {
    const key = scoreKey(c.kind, c.signalId, c.basis);
    const ids = legMarketIds(c.kind, c.payload);
    const legCount = c.kind === 'calibration' ? 1 : (Array.isArray(c.payload?.legs) ? c.payload.legs.length : 0);
    if (legCount === 0 || ids.length !== legCount) {
      failures.push(`${key}@${c.eventSeq}: malformed payload: ${ids.length} leg marketId(s) for ${legCount} leg(s)`);
      continue;
    }
    let result;
    try { result = scoreSignal(c.kind, c.payload, marketsById); }
    catch (e) { failures.push(`${key}@${c.eventSeq}: replay threw: ${e?.message ?? e}`); continue; }
    const awaiting = result.status === 'open' && awaitingResolution(ids.map((id) => marketsById.get(id)), nowMs);
    out.push({ c, key, ids, result, awaiting });
  }
  return { failures, notes, out };
}

/**
 * No candidate with every leg settled (final or void) may stay unscored for more than UNSCORED_MAX_MS (24 h) after its
 * newest leg closedTime. A pending exclusion (live excluded row, legs []) counts: its would-be P&L is owed.
 * @param {ReturnType<typeof evaluateCandidates>} evaluated @param {Map<string, object>} marketsById
 * @param {number} nowMs @param {string|null} scoredAtMax newest scored_at (for the message)
 * @returns {{failures:string[], notes:string[], open:number, openByBasis:{qualified:number, anchor:number}, awaiting:number}}
 */
export function checkUnscored(evaluated, marketsById, nowMs, scoredAtMax) {
  const failures = [...evaluated.failures];
  const { out } = evaluated;
  const maxH = UNSCORED_MAX_MS / 3_600_000;
  let open = 0, awaiting = 0;
  const openByBasis = { qualified: 0, anchor: 0 };
  for (const { c, key, ids, result, awaiting: aw } of out) {
    if (result.status === 'open') {
      if (!c.exclusion && !c.inherited) { open++; openByBasis[c.basis]++; }
      if (aw) awaiting++;
      continue;
    }
    const newest = Math.max(...ids.map((id) => parseGammaTime(marketsById.get(id)?.closedTime)));
    const what = c.exclusion ? `pending exclusion #${c.exclusion.id} (excluded, no would-be P&L)`
      : c.inherited ? `unscored (carried exclusion from #${c.inherited.fromId})` : 'unscored';
    const last = `newest score written ${scoredAtMax ?? 'never'}`;
    if (!Number.isFinite(newest)) failures.push(`${key}@${c.eventSeq}: all legs settled (${result.status}), ${what}, leg closedTime unparseable; ${last}`);
    else if (nowMs - newest > UNSCORED_MAX_MS) {
      failures.push(`${key}@${c.eventSeq}: all legs settled (${result.status}), ${what} ${((nowMs - newest) / 3_600_000).toFixed(1)} h after the newest leg closed (max ${maxH} h); ${last}`);
    }
  }
  return { failures, notes: [`${out.length} candidate(s) without a live score checked (${open} open, ${awaiting} awaiting)`], open, openByBasis, awaiting };
}

/** AMBER/INFO lines for open candidates with a leg closed > 7 days and not settled. Never failures.
 *  @param {ReturnType<typeof evaluateCandidates>} evaluated @param {Map<string, object>} marketsById */
export function awaitingList(evaluated, marketsById) {
  return evaluated.out.filter((x) => x.awaiting).map(({ key, c, ids }) => {
    const stuck = ids.filter((id) => {
      const m = marketsById.get(id);
      return m && m.closed === true && m.umaResolutionStatus !== 'resolved' && m.resolutionStatus !== 'resolved';
    }).map((id) => `${id} (uma ${marketsById.get(id).umaResolutionStatus ?? 'null'}, closed ${marketsById.get(id).closedTime})`);
    return `AMBER awaiting resolution > 7 days: ${key}@${c.eventSeq} legs ${stuck.join(', ')}`;
  });
}

/**
 * count:'exact' cross-check of one read against a count taken BEFORE it. The tables only grow (scan appends events and
 * anchors; the scorer inserts scores), so a healthy read may see more rows than the earlier count: paged >= exact
 * passes, paged < exact (a truncated page read) fails.
 * @param {string} table @param {number|null|undefined} exact @param {number} paged
 */
export function checkCountAtLeast(table, exact, paged) {
  if (exact == null || !Number.isFinite(Number(exact))) return { failures: [`${table}: exact count unavailable`], notes: [] };
  if (paged < Number(exact)) return { failures: [`${table}: paged total ${paged} < exact count ${exact} taken before the read (truncated read?)`], notes: [] };
  return { failures: [], notes: [`${table}: paged total ${paged} >= exact count ${exact} taken before the read`] };
}

/**
 * checkCountAtLeast per table: {table, exact, paged}; missing:true (optional calibration table absent) counts as 0.
 * @param {{table:string, exact:number|null, paged:number, missing?:boolean}[]} tables
 */
export function checkLogCounts(tables) {
  const failures = [], notes = [];
  for (const t of tables) {
    const r = checkCountAtLeast(t.table, t.missing ? 0 : t.exact, t.paged);
    failures.push(...r.failures); notes.push(...r.notes);
  }
  return { failures, notes };
}

/** Two live rows for one key (chainTails duplicates) are a failure. */
export function checkDuplicates(duplicates) {
  return { failures: duplicates.map(({ key, ids }) => `duplicate live rows for ${key}: ids ${ids.join(', ')}`) };
}

/** Live rows by basis and status (excluded rows are skipped by the formula replay but counted). */
export function liveCounts(tails) {
  const n = { qualified: { scored: 0, void: 0, excluded: 0 }, anchor: { scored: 0, void: 0, excluded: 0 } };
  for (const r of tails.values()) {
    const b = n[/** @type {'qualified'|'anchor'} */ (r.basis)];
    if (b && r.status in b) b[/** @type {'scored'|'void'|'excluded'} */ (r.status)]++;
  }
  return n;
}

const basisPart = (name, c) => `${name}: ${c.scored} scored, ${c.void} void, ${c.excluded} excluded, ${c.open} open`;

/** "PASS (qualified: N scored, V void, X excluded, O open · anchor: ..., A awaiting)" or "FAIL (k check(s) failed; ...)". */
export function summaryLine({ failures, qualified, anchor, awaiting }) {
  const tail = `${basisPart('qualified', qualified)} · ${basisPart('anchor', anchor)}, ${awaiting} awaiting`;
  return failures.length ? `FAIL (${failures.length} check(s) failed; ${tail})` : `PASS (${tail})`;
}

/**
 * Every display row equals buildDisplay of its score (stored legs + the scored event's full payload); a display row for
 * an unknown score id fails. Score rows without a display row are counted (back-fill progress), not failures.
 * @param {any[]} rows full signal_scores rows (with legs) @param {Map<number, object>} displays score_id -> display
 * @param {(row: any) => object|null} payloadOf the event payload at row.event_seq (null = not found)
 * @returns {{failures: string[], notes: string[], checked: number, missing: number}}
 */
export function checkDisplays(rows, displays, payloadOf) {
  const failures = [];
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  let checked = 0;
  for (const [id, stored] of displays) {
    const r = byId.get(Number(id));
    if (!r) { failures.push(`signal_score_display #${id}: no signal_scores row with this id`); continue; }
    const payload = payloadOf(r);
    if (payload == null) { failures.push(`${label(r)}: display row exists but no opened/resized event at event_seq ${r.event_seq}`); continue; }
    const want = buildDisplay(r, payload, Number.isInteger(stored?.v) ? stored.v : undefined); // rebuilt at its own version
    checked++;
    if (!isDeepStrictEqual(stored, want)) {
      failures.push(`${label(r)}: display row != recomputed display (stored ${JSON.stringify(stored)} · recomputed ${JSON.stringify(want)})`);
    }
  }
  const missing = rows.filter((r) => !displays.has(Number(r.id))).length;
  return { failures, notes: [`${checked} display row(s) equal the recomputed display; ${missing} score row(s) without one yet (back-fill)`], checked, missing };
}

/** record_counts() (countsFromRpc shape) vs the JS reference (recordCounts). @returns {string[]} differences */
export function diffCounts(rpc, js) {
  const out = [];
  for (const k of ['edgeOpen', 'calibrationOpen', 'notCountedLogged', 'missingDisplay']) {
    if (js[k] == null) continue;
    if (rpc[k] !== js[k]) out.push(`${k}: rpc ${rpc[k]} != js ${js[k]}`);
  }
  const a = [...rpc.countedAnchorKeys].sort(), b = [...js.countedAnchorKeys].sort();
  if (!isDeepStrictEqual(a, b)) out.push(`countedAnchorKeys: rpc [${a.slice(0, 5).join(', ')}${a.length > 5 ? ', …' : ''}] (${a.length}) != js [${b.slice(0, 5).join(', ')}${b.length > 5 ? ', …' : ''}] (${b.length})`);
  return out;
}
