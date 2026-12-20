// lib/verify-edges-checks.mjs — pure check functions behind scripts/gates/verify-edges.mjs (no env, no network).
// Each returns { failures: string[], notes: string[], ... }; the script does the (read-only) I/O.

import { createHash } from 'node:crypto';
import { canonicalJson, deadlinePairVerified } from '../core/edges/detect.js';
import { RESOLUTION_RULE, worstResolution } from '../core/edges/resolution.js';
import { walkBasket, walkBasketTopUp } from '../core/edges/book.js';
import { validateEdge } from '../core/edges/validate.js';
import { feeFnFromSchedule, FEE_MODEL } from './ingest/fees.mjs';
import { decodeShardedUniverse, isSharded } from './universe-codec.mjs';

export const UNIVERSE_MAX_AGE_MS = 45 * 60_000;
export const EDGES_MAX_AGE_MS = 5 * 60_000;
const TOL = 1e-6;
// stored fees are implied (gross − net); gross, net and the walk's fees are each r6-rounded, so the
// implied value can differ from the replayed fees by up to 1.5e-6 on a faithful replay
const FEE_TOL = 2e-6;
const r6 = (x) => Math.round(x * 1e6) / 1e6;

/** Probe of a table: 'missing' (exit 2) ONLY for PGRST205 / 42P01 / "does not exist"; any other error
 *  (incl. a bare 404 with no code) is a real 'error' (exit 1); no error is 'ok'. `status` is accepted and ignored.
 *  @param {{ error: any, status?: number }} probe */
export function classifyProbe({ error }) {
  if (!error) return 'ok';
  if (error.code === 'PGRST205' || error.code === '42P01' || /does not exist|could not find the table/i.test(error.message ?? '')) return 'missing';
  return 'error';
}

/** Service-role DELETE probe (0019 append-only): 42501 = denied (pass); success = 0019 not applied. */
export function classifyDeleteProbe({ error }) {
  if (!error) return 'allowed';
  return error.code === '42501' ? 'denied' : 'error';
}

/** count:'exact' cross-check against the paged read. */
export function checkCount(table, exact, paged) {
  if (exact == null || !Number.isFinite(Number(exact))) return { failures: [`${table}: exact count unavailable`], notes: [] };
  if (Number(exact) !== paged) return { failures: [`${table}: exact count ${exact} != paged total ${paged}`], notes: [] };
  return { failures: [], notes: [`${table}: exact count ${exact} = paged total`] };
}

export function summaryLine({ failures, edges, anchors, version }) {
  const tail = `${edges} edges, ${anchors} anchors, universe v${version ?? 'none'}`;
  return failures.length ? `FAIL (${failures.length} check(s) failed; ${tail})` : `PASS (${tail})`;
}

/** Has this stored edge been computed under the PR 6.4 reason order (resolution_disputed after past_end_date)?
 *  `resolutionRule` is the marker; rows without it replay under the order without that reason. */
export const isResolutionRule = (edge) => edge?.resolutionRule === RESOLUTION_RULE;

/** Does a stored edge carry a disputed leg under the 6.4 rule? (Rows computed before it never count as disputed.) */
export const hasDisputedLeg = (edge) => isResolutionRule(edge) && (edge.legs ?? []).some((l) => l?.resolution === 'disputed');

/** Untradable reason implied by the stored fields, same precedence as core/edges/detect.js REASON_ORDER, replayed
 *  under the row's own rule version (PR 6.4: rows without resolutionRule use the order without resolution_disputed).
 *  Fee-unknown is taken from the stored reason (it is a scan-time fact). */
export function expectedReason(edge) {
  if (edge.reason === 'fee_unknown') return 'fee_unknown';
  if (edge.daysToResolution !== null && edge.daysToResolution <= 0) return 'past_end_date';
  if (hasDisputedLeg(edge)) return 'resolution_disputed';
  if (edge.family === 'deadline' && edge.deadlineVerified !== true) return 'deadline_unverified';
  if (edge.minOrderShares != null && edge.shares < edge.minOrderShares) return 'below_min_order';
  return edge.net > 0 ? null : 'net_not_positive';
}
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/**
 * Combined layout: chunkRows = the pointer version's rows, decoded with `decode`. Sharded layout (0030, pointer carries
 * a manifest for its own version): chunkRows = every manifest piece's rows ({version, idx, data}), and
 * `decodeSharded` (lib/universe-codec.mjs decodeShardedUniverse) verifies the manifest sha AND every piece's sha.
 * @param {{pointer:object|null, chunkRows:{version?:string,idx:number,data:string}[], nowMs:number, decode:(a:{chunks:string[],sha256:string})=>object, decodeSharded?:(p:object, rows:Map<string,object[]>)=>object}} a
 */
export function checkUniverse({ pointer, chunkRows, nowMs, decode, decodeSharded = decodeShardedUniverse }) {
  const failures = [], notes = [];
  if (!pointer) return { failures: ['universe: no scan_universe pointer row (id=1)'], notes, decoded: null };
  if (!pointer.version) return { failures: ['universe: pointer has null version (no universe written since migration 0018)'], notes, decoded: null };
  const age = nowMs - Date.parse(pointer.refreshed_at);
  if (!Number.isFinite(age)) failures.push(`universe: refreshed_at unparseable (${pointer.refreshed_at})`);
  else if (age < 0) failures.push(`universe: refreshed_at is in the future (${pointer.refreshed_at})`);
  else if (age > UNIVERSE_MAX_AGE_MS) failures.push(`universe: stale, ${(age / 60_000).toFixed(1)} min old (max 45)`);
  else notes.push(`universe ${pointer.version}: ${(age / 60_000).toFixed(1)} min old, ${pointer.events} events`);

  if (isSharded(pointer)) {
    const byVersion = new Map();
    for (const r of chunkRows) byVersion.set(r.version, [...(byVersion.get(r.version) ?? []), r]);
    let decoded = null;
    try {
      decoded = decodeSharded(pointer, byVersion);
      const m = pointer.manifest;
      notes.push(`universe decodes (manifest + ${m.shards.length} shards + fee piece sha verified), ${decoded.structures?.length ?? 0} structures`);
    } catch (e) { failures.push(`universe: decode failed: ${e.message}`); }
    return { failures, notes, decoded };
  }
  const rows = [...chunkRows].sort((a, b) => a.idx - b.idx);
  if (rows.length !== pointer.chunk_count || rows.some((r, i) => r.idx !== i)) {
    failures.push(`universe: ${rows.length} chunk rows for version ${pointer.version}, pointer says ${pointer.chunk_count}`);
    return { failures, notes, decoded: null };
  }
  let decoded = null;
  try { decoded = decode({ chunks: rows.map((r) => r.data), sha256: pointer.sha256 }); notes.push(`universe decodes (sha verified), ${decoded.structures?.length ?? 0} structures`); }
  catch (e) { failures.push(`universe: decode failed: ${e.message}`); }
  return { failures, notes, decoded };
}

/** edges_current rows: [{updated_at}]. Empty is a pass (caller has already established the universe is fresh). */
export function checkEdgesFresh({ rows, nowMs }) {
  if (!rows.length) return { failures: [], notes: ['no edges right now (edges_current is empty; universe fresh)'] };
  const newest = Math.max(...rows.map((r) => Date.parse(r.updated_at)));
  if (!Number.isFinite(newest)) return { failures: ['edges_current: updated_at unparseable'], notes: [] };
  const age = nowMs - newest;
  if (age > EDGES_MAX_AGE_MS) return { failures: [`edges_current: newest update ${(age / 60_000).toFixed(1)} min old (max 5)`], notes: [] };
  return { failures: [], notes: [`edges_current newest update ${(Math.max(age, 0) / 60_000).toFixed(1)} min old, ${rows.length} rows`] };
}

/** token -> fee fn | null, rebuilt from the decoded universe the same way lib/scan-run.mjs does. */
export function buildTokenFeeFn({ structures, feeSchedules }) {
  const m = new Map();
  for (const s of structures ?? []) {
    for (const l of s.legs ?? []) {
      const fn = l.fee == null ? null : feeFnFromSchedule((feeSchedules ?? [])[l.fee]);
      m.set(l.yesToken, fn); m.set(l.noToken, fn);
    }
  }
  return m;
}

/** eventId -> structure, from the decoded universe (deadline verdict recompute).
 *  @param {{ structures?: object[] }} [universe] */
export function buildStructureIndex({ structures } = {}) {
  const m = new Map();
  for (const s of structures ?? []) if (s && s.eventId != null) m.set(String(s.eventId), s);
  return m;
}

/** Close grace (R2, 0028): the most consecutive missed scans a current row may show (lib/edges-diff.mjs CLOSE_GRACE). */
export const MAX_ABSENT_SCANS = 2;

/** rows [{id, absent_scans?}]: absent_scans must be an integer in [0, MAX_ABSENT_SCANS] (absent column = pre-0028). */
export function checkAbsent(rows, table = 'edges_current') {
  const failures = [];
  let absent = 0;
  for (const r of rows) {
    if (!('absent_scans' in r)) continue;
    const n = r.absent_scans;
    if (!Number.isInteger(n) || n < 0 || n > MAX_ABSENT_SCANS) failures.push(`${table} ${r.id}: absent_scans ${n} outside 0..${MAX_ABSENT_SCANS} (the 3rd miss must close it)`);
    else if (n > 0) absent++;
  }
  return { failures, notes: [`${table}: ${absent} row(s) missing at the last scan(s) (absent_scans 1..${MAX_ABSENT_SCANS}; replay skipped for them)`], absent };
}

/**
 * One edges_current row's edge. `logged` is its logged_edge column (pass undefined to skip that check).
 * `absent` (absent_scans > 0, close grace R2): the stored checks (schema, hash, stored-field tradable/reason invariants)
 * still run, the universe-dependent ones (deadline recompute, fee resolution, replay) are skipped: the edge was not
 * re-detected at the last scan, so its structure or fee may have left the universe.
 * @param {object} edge
 * @param {{ tokenFeeFn?: Map<string, Function|null>, logged?: object, rowId?: string,
 *   structureOf?: Map<string, object>, absent?: boolean }} [opts] the maps come from buildTokenFeeFns / buildStructureIndex
 * @returns {{failures:string[], replaySkipped:boolean, worstOfTwo?:boolean,
 *   newRule?: {net:number, netUsdcFee?:number, netShareFee?:number, shares:number, flips:boolean} | null}}
 */
export function checkEdge(edge, { tokenFeeFn, logged, rowId, structureOf, absent = false } = {}) {
  const failures = [];
  const id = edge?.id ?? '(no id)';
  const fail = (m) => failures.push(`edge ${id}: ${m}`);
  if (rowId !== undefined && rowId !== edge?.id) fail(`row id ${rowId} != edge.id ${edge?.id}`);
  if (logged !== undefined && (logged === null || typeof logged !== 'object')) fail('logged_edge is null');

  const v = validateEdge(edge);
  if (!v.ok) { fail(`schema invalid: ${v.errors.join('; ')}`); return { failures, replaySkipped: false }; }

  if (sha256(canonicalJson(edge.booksUsed)) !== edge.booksSha256) fail('booksSha256 does not match sha256(canonicalJson(booksUsed))');

  if (isWorstOfTwo(edge) && 'netUsdcFee' in edge) {
    const worse = Math.min(edge.netUsdcFee, edge.netShareFee);
    if (Math.abs(edge.net - worse) > TOL) fail(`net ${edge.net} != the worse of netUsdcFee ${edge.netUsdcFee} / netShareFee ${edge.netShareFee}`);
  } else if (isWorstOfTwo(edge) && edge.reason !== 'fee_unknown') fail('feeModel set but the per-model nets are missing on a fee-known edge');
  if (isWorstOfTwo(edge) && (edge.legShares ?? []).some((x) => x < edge.shares - TOL)) fail(`a leg buys fewer shares than the basket delivers (${edge.legShares} < ${edge.shares})`);
  if (edge.tradable === true) {
    if (!(edge.net > 0)) fail(`tradable with net=${edge.net}`);
    if (isWorstOfTwo(edge) && !(edge.netUsdcFee > 0 && edge.netShareFee > 0)) fail(`tradable but a fee model's net is not positive (USDC ${edge.netUsdcFee}, shares ${edge.netShareFee})`);
    if (edge.daysToResolution !== null && edge.daysToResolution <= 0) fail(`tradable with daysToResolution=${edge.daysToResolution}`);
    if (edge.reason === 'fee_unknown') fail('tradable with reason fee_unknown');
    if (hasDisputedLeg(edge)) fail('tradable with a disputed leg (resolution_disputed)');
  }
  // PR 6.4: the edge-level flag is the worst leg flag; flags exist only under the 6.4 rule
  if (isResolutionRule(edge)) {
    const worst = worstResolution((edge.legs ?? []).map((l) => l?.resolution));
    if ((edge.resolution ?? null) !== worst) fail(`resolution ${edge.resolution ?? 'absent'} != the worst leg flag ${worst ?? 'none'}`);
  } else if (edge.resolution !== undefined || (edge.legs ?? []).some((l) => l?.resolution !== undefined)) {
    fail('resolution flags on a row without resolutionRule');
  }
  if (absent) {
    const exp = expectedReason(edge);
    if (edge.reason !== exp) fail(`reason ${edge.reason} != ${exp} implied by the stored fields`);
    return { failures, replaySkipped: true };
  }

  const fns = edge.legs.map((l) => tokenFeeFn?.get(l.token));
  const feeKnown = fns.every((f) => typeof f === 'function');

  // deadline allow-list: a stored verdict must match deadlinePairVerified re-run on the stored universe's
  // rulesWindow flag + leg creation times. The universe holds no rules text, so this does NOT re-check the
  // classifier's wording verdict (that is proven by the hermetic suite + the live dry scan). Skipped when this
  // event's structure or a leg is not in the current universe, or the edge predates the flag.
  if (edge.family === 'deadline' && structureOf && 'deadlineVerified' in edge) {
    const s = structureOf.get(String(edge.eventId));
    const yes = edge.legs.find((l) => l.side === 'YES'), no = edge.legs.find((l) => l.side === 'NO');
    const ys = s?.legs?.find((l) => l.marketId === yes?.marketId), ns = s?.legs?.find((l) => l.marketId === no?.marketId);
    if (s && ys && ns) {
      const v = deadlinePairVerified(s, ys, ns);
      if ((edge.deadlineVerified === true) !== v) fail(`deadlineVerified ${edge.deadlineVerified === true} but universe recompute says ${v}`);
    }
  }

  // tradable === (net>0 && fee known && !pastEnd && !disputed (6.4 rows) && (family!=='deadline' || deadlineVerified) && !belowMin)
  const exp = expectedReason(edge);
  if (edge.reason !== exp) fail(`reason ${edge.reason} != ${exp} implied by the stored fields`);
  const pastEnd = edge.daysToResolution !== null && edge.daysToResolution <= 0;
  const belowMin = edge.minOrderShares != null && edge.shares < edge.minOrderShares;
  const disputed = hasDisputedLeg(edge);
  const expTradable = edge.net > 0 && feeKnown && edge.reason !== 'fee_unknown' && !pastEnd && !disputed && (edge.family !== 'deadline' || edge.deadlineVerified === true) && !belowMin;
  if (edge.tradable !== expTradable) {
    fail(`tradable=${edge.tradable} but expected ${expTradable} (net ${edge.net}, fee known ${feeKnown}, pastEnd ${pastEnd}, disputed ${disputed}, family ${edge.family}, belowMin ${belowMin})`);
  }

  if (!feeKnown) {
    if (edge.tradable === true) fail('tradable but a leg fee cannot be resolved from the stored universe');
    return { failures, replaySkipped: true };
  }
  // Fee rule version (PR 4.2): a row is replayed under the rule it was computed under. `feeModel` present = worst of
  // two with top-up sizing (walkBasketTopUp: shares delivered, legShares bought, net = the smaller net); absent = the
  // pre-4.2 USDC-only rule. Old rows are not failed for predating the rule; `newRule` reports how they would fare.
  const worstOfTwo = isWorstOfTwo(edge);
  let w = null;
  try { w = worstOfTwo ? walkBasketTopUp(edge.booksUsed, edge.payout, fns, edge.maxLevels) : walkBasket(edge.booksUsed, edge.payout, fns, edge.maxLevels); }
  catch (e) { fail(`replay threw: ${e.message}`); return { failures, replaySkipped: false, worstOfTwo }; }
  if (!w) fail('replay: walkBasket returned null (no edge on the stored books)');
  else {
    if (Math.abs(w.shares - edge.shares) > TOL) fail(`replay shares ${w.shares} != stored ${edge.shares}`);
    if (Math.abs(w.perShareCost - edge.perShareCost) > TOL) fail(`replay perShareCost ${w.perShareCost} != stored ${edge.perShareCost}`);
    if (Math.abs(w.gross - edge.gross) > TOL) fail(`replay gross ${w.gross} != stored ${edge.gross}`);
    if (Math.abs(w.net - edge.net) > TOL) fail(`replay net ${w.net} != stored ${edge.net}`);
    if (worstOfTwo && 'netUsdcFee' in edge) {
      if (Math.abs(w.netUsdcFee - edge.netUsdcFee) > TOL) fail(`replay netUsdcFee ${w.netUsdcFee} != stored ${edge.netUsdcFee}`);
      if (Math.abs(w.netShareFee - edge.netShareFee) > TOL) fail(`replay netShareFee ${w.netShareFee} != stored ${edge.netShareFee}`);
      const ls = edge.legShares ?? [];
      if (ls.length !== w.legShares.length || w.legShares.some((x, i) => Math.abs(x - ls[i]) > TOL)) fail(`replay legShares ${w.legShares} != stored ${ls}`);
      const storedFees = r6(edge.gross - edge.netUsdcFee);
      if (Math.abs(w.fees - storedFees) > FEE_TOL) fail(`replay fees ${w.fees} != stored gross − netUsdcFee ${storedFees}`);
    } else {
      const storedFees = r6(edge.gross - edge.net);
      if (Math.abs(w.fees - storedFees) > FEE_TOL) fail(`replay fees ${w.fees} != stored gross − net ${storedFees}`);
    }
  }
  return { failures, replaySkipped: false, worstOfTwo, ...(worstOfTwo ? {} : { newRule: newRuleVerdict(edge, edge.booksUsed, fns) }) };
}

/** Has this stored edge been computed under the PR 4.2 fee rule (worst of two, top-up sizing)? `feeModel` is the marker. */
export const isWorstOfTwo = (edge) => edge?.feeModel === FEE_MODEL;

/** A pre-4.2 row re-priced under the 4.2 rule on its own stored books (informational, never a failure): the new
 *  walk's nets and whether a tradable row would lose its tradable flag. The stored books are only the prefix the old
 *  walk touched, so a top-up that needs a deeper level is cut at that depth (the verdict can only be pessimistic). */
export function newRuleVerdict(edge, booksUsed, fns) {
  let w = null;
  try { w = walkBasketTopUp(booksUsed, edge.payout, fns, edge.maxLevels); } catch { return null; }
  if (!w) return null;
  return { net: w.net, netUsdcFee: w.netUsdcFee, netShareFee: w.netShareFee, shares: w.shares, flips: edge.tradable === true && !(w.net > 0) };
}

export const DUP_WINDOW_MS = 48 * 3_600_000;

/** Overlapping scans (PR 2.2 acceptance): no id may have two `opened` events in the same UTC minute within the last
 *  48 h. events: [{edge_id, kind, at}] (any kinds; only `opened` counted). */
export function checkDuplicateOpened(events, nowMs, { idCol = 'edge_id', label = 'edge', windowMs = DUP_WINDOW_MS } = {}) {
  const seen = new Map();
  for (const e of events) {
    if (e.kind !== 'opened') continue;
    const t = Date.parse(e.at);
    if (!Number.isFinite(t) || t < nowMs - windowMs) continue;
    const key = `${e[idCol]}|${new Date(t).toISOString().slice(0, 16)}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const dups = [...seen].filter(([, n]) => n > 1);
  const failures = dups.slice(0, 20).map(([k, n]) => `${label} ${k.split('|')[0]}: ${n} opened events in minute ${k.split('|')[1]}Z (overlapping scans?)`);
  if (dups.length > 20) failures.push(`… ${dups.length - 20} more duplicate (id, minute) pairs`);
  return { failures, notes: [`no duplicate ${label} opened per id per minute in the last ${windowMs / 3_600_000} h`].filter(() => !dups.length) };
}

/** Every edge id with an `opened` event needs an anchor whose opened_seq is its EARLIEST opened seq. */
export function checkAnchors(events, anchors) {
  const failures = [];
  const earliest = new Map();
  for (const e of events) {
    if (e.kind !== 'opened') continue;
    const cur = earliest.get(e.edge_id);
    if (cur === undefined || Number(e.seq) < cur) earliest.set(e.edge_id, Number(e.seq));
  }
  const anchorOf = new Map(anchors.map((a) => [a.edge_id, Number(a.opened_seq)]));
  for (const [id, seq] of earliest) {
    if (!anchorOf.has(id)) failures.push(`anchor: edge ${id} has an opened event (seq ${seq}) but no edge_anchors row`);
    else if (anchorOf.get(id) !== seq) failures.push(`anchor: edge ${id} opened_seq ${anchorOf.get(id)} != earliest opened seq ${seq}`);
  }
  return { failures, notes: [`${earliest.size} edge ids with opened events checked against anchors`] };
}
