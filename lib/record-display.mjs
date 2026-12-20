// lib/record-display.mjs — the /track-record display row (pure, no I/O, no clock; ruling R10).
//
// A display row is what the page prints for one signal_scores row, fixed at scoring time and stored insert-once in
// signal_score_display (migration 0024), so the page never reads the event logs:
//  - from the counted (or anchor) event's payload: the labels (eventTitle / first leg question / question), the edge
//    family, the calibration market link (marketId), the books hash and the bin the signal was rated in;
//  - from the score's own legs: the resolution time (latest leg closedTime) and, for calibration, the leg's side and won
//    (the "did the bins hold" tally), so the page read never selects `legs`.
// Absent and null fields are omitted (every reader treats null and absent the same). `v` is the builder version: a
// stored row must equal buildDisplay of its score at that version (scripts/gates/verify-scores.mjs).
//
// Also the JS reference of the record_counts() RPC (recordCounts), used by the gate to cross-check the SQL and by tests.
import { parseGammaTime } from '../core/calibration/sample.js';
import { qualifyingEvent } from '../core/record/score.js';

// v2 (PR 6.4) adds `resolution` (the logged edge's worst leg flag / the signal's flag: 'proposed' | 'disputed', omitted
// when absent). A stored row is rebuilt at ITS version (buildDisplay's `v`), so v1 rows stay valid as they are.
export const DISPLAY_VERSION = 2;

// The payload fields buildDisplay reads (each is in record-store's EDGE_PAYLOAD_FIELDS / CAL_PAYLOAD_FIELDS). The
// back-fill reads these from the event log by JSON path; for edges it reads only the first leg's question
// (`legs->0->question`), never the leg array.
export const EDGE_DISPLAY_FIELDS = ['eventTitle', 'family', 'booksSha256', 'resolution'];
export const CAL_DISPLAY_FIELDS = ['question', 'marketId', 'booksSha256', 'side', 'binKey', 'binsVersion', 'bin', 'resolution'];
/** Fields a builder version does not know (they are left out of rows built at that version). */
const NEW_IN = { resolution: 2 };
const known = (f, v) => (NEW_IN[f] ?? 1) <= v;
const BIN_FIELDS = ['rate', 'lo', 'hi'];

const present = (v) => v !== null && v !== undefined;
function put(o, k, v) {
  if (present(v)) o[k] = v;
}

/** Latest leg closedTime as ISO, or null (the page then falls back to scored_at). @param {unknown} legs */
export function legsResolvedAt(legs) {
  const ts = (Array.isArray(legs) ? legs : []).map((l) => parseGammaTime(l?.closedTime)).filter(Number.isFinite);
  return ts.length ? new Date(Math.max(...ts)).toISOString() : null;
}

/**
 * @param {{kind:'edge'|'calibration', legs:unknown}} score the score row (or toRow output): kind + its stored legs
 * @param {object|null|undefined} payload the scored event's payload (at least the *_DISPLAY_FIELDS; edges also legs[0])
 * @param {number} [v] builder version (default the current one; the gate passes a stored row's own `v`)
 * @returns {Record<string, unknown>} plain JSON (round-trips through jsonb unchanged)
 */
export function buildDisplay(score, payload, v = DISPLAY_VERSION) {
  const p = payload ?? {};
  const d = { v };
  if (score.kind === 'calibration') {
    for (const f of CAL_DISPLAY_FIELDS) {
      if (f !== 'bin' && known(f, v)) put(d, f, p[f]);
    }
    if (p.bin && typeof p.bin === 'object' && !Array.isArray(p.bin)) {
      const bin = {};
      for (const f of BIN_FIELDS) put(bin, f, p.bin[f]);
      d.bin = bin;
    } else put(d, 'bin', p.bin);
    const leg = Array.isArray(score.legs) ? score.legs[0] : null;
    put(d, 'legSide', leg?.side);
    put(d, 'legWon', leg?.won);
  } else {
    for (const f of EDGE_DISPLAY_FIELDS) if (known(f, v)) put(d, f, p[f]);
    put(d, 'legQuestion', Array.isArray(p.legs) ? p.legs[0]?.question : undefined);
  }
  put(d, 'resolvedAt', legsResolvedAt(score.legs));
  return d;
}

/**
 * What lib/record-format.mjs reads for one row, from a display row: a payload-shaped object (the same fields the
 * event payload had), the resolution time, and the first leg's side/won.
 * @param {string} kind @param {Record<string, any>} d
 * @returns {{payload: Record<string, unknown>, resolvedAt: string|null, leg0: {side?: unknown, won?: unknown}|null}}
 */
export function viewFromDisplay(kind, d) {
  /** @type {Record<string, unknown>} */
  const payload = {};
  if (kind === 'calibration') {
    for (const f of CAL_DISPLAY_FIELDS) put(payload, f, d[f]);
  } else {
    for (const f of EDGE_DISPLAY_FIELDS) put(payload, f, d[f]);
    if (present(d.legQuestion)) payload.legs = [{ question: d.legQuestion }];
  }
  const leg0 = kind === 'calibration' && (present(d.legSide) || present(d.legWon)) ? { side: d.legSide, won: d.legWon } : null;
  return { payload, resolvedAt: typeof d.resolvedAt === 'string' ? d.resolvedAt : null, leg0 };
}

/**
 * JS reference of record_counts() (migration 0024). Same inputs the old page read had.
 * @param {{kind:string, signalId:string, events:{seq:number, kind:string, payload:object}[]}[]} logs opened/resized
 *   events per signal (payloads need only the isCounted inputs)
 * @param {{id:number|string, kind:string, signal_id:string, basis:string}[]} scores every signal_scores row
 * @param {Set<number>|null} displayIds score ids that have a display row (null = unknown: missing_display null)
 * @returns {{edgeOpen:number, calibrationOpen:number, notCountedLogged:number, missingDisplay:number|null, countedAnchorKeys:string[]}}
 */
export function recordCounts(logs, scores, displayIds = null) {
  const qualified = new Set(scores.filter((r) => r.basis === 'qualified').map((r) => `${r.kind}|${r.signal_id}`));
  const anchored = new Set(scores.filter((r) => r.basis === 'anchor').map((r) => `${r.kind}|${r.signal_id}`));
  const out = { edgeOpen: 0, calibrationOpen: 0, notCountedLogged: 0, missingDisplay: null, countedAnchorKeys: [] };
  for (const l of logs) {
    const key = `${l.kind}|${l.signalId}`;
    const counted = qualifyingEvent(l.events) != null;
    if (!counted) {
      out.notCountedLogged++;
      continue;
    }
    if (!qualified.has(key)) {
      if (l.kind === 'edge') out.edgeOpen++;
      else if (l.kind === 'calibration') out.calibrationOpen++;
    }
    if (anchored.has(key)) out.countedAnchorKeys.push(key);
  }
  out.countedAnchorKeys.sort();
  if (displayIds) out.missingDisplay = scores.filter((r) => !displayIds.has(Number(r.id))).length;
  return out;
}

/** record_counts() row (snake_case, bigint as number or string) -> recordCounts shape. Throws on a malformed row. */
export function countsFromRpc(row) {
  const n = (k) => {
    const v = Number(row?.[k]);
    if (row?.[k] == null || !Number.isInteger(v) || v < 0) throw new Error(`record_counts: bad ${k} ${JSON.stringify(row?.[k])}`);
    return v;
  };
  const keys = row?.counted_anchor_keys ?? [];
  if (!Array.isArray(keys)) throw new Error('record_counts: counted_anchor_keys is not an array');
  return {
    edgeOpen: n('edge_open'),
    calibrationOpen: n('calibration_open'),
    notCountedLogged: n('not_counted_logged'),
    missingDisplay: n('missing_display'),
    countedAnchorKeys: [...keys].map(String).sort(),
  };
}
