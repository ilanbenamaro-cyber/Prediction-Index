// lib/edges-diff.mjs — pure diff of two edge sets into event lists (no I/O).
// prev = Map<id, { edge, logged, absentScans?, gaps? }>; next = Map<id, Edge>.
// resized = size (shares) moved >= resizeFrac (edges RESIZE_FRAC 25%, calibration CAL_RESIZE_FRAC 50%, plan R2) vs the
// last LOGGED state (opened/resized), or |Δ netPerShare| >= 0.005,
// or (controller ruling R10, refining O3) the new state is counted (tradable and >= $1) while the logged baseline is not,
// so the signal record sees the earliest counted moment immediately. Moves OUT of counted are not force-logged (the
// thresholds above still apply): the baseline only becomes counted when a counted event is logged, so each id logs at
// most one forced event per uncounted baseline and a flickering signal cannot flood the log.
// Slow drift accumulates against the logged baseline instead of resetting each scan.
// closed carries the last logged edge (and so its logged books); opened/resized carry the new edge.
//
// Close grace (plan ruling R2, opts.grace = CLOSE_GRACE when the store has migration 0028's columns, else 0 = the old
// close-on-first-miss behaviour): an id missing from `next` for its 1st..grace-th consecutive scan stays current with
// absentScans = n (diff.absent: id -> n) and logs NOTHING; the (grace+1)-th consecutive miss logs `closed`. An id back
// in `next` while absentScans > 0 logs no `opened` (it is still in prev), is listed in diff.returned (the store adds 1
// to its gaps counter) and is diffed against its logged baseline like any carried id. The anchor (earliest opened) and
// the first counted moment (earliest counted opened/resized) are unchanged: a present counted state with an uncounted
// baseline is still logged at the same scan (forced resize instead of a re-open).

export const RESIZE_FRAC = 0.25;
export const CAL_RESIZE_FRAC = 0.5;
export const RESIZE_NET = 0.005;
export const CLOSE_GRACE = 2;
import { isCounted } from '../core/record/value.js';

const EPS = 1e-9; // float slack so exact-boundary moves count

export function isResized(prev, next, resizeFrac = RESIZE_FRAC) {
  const dShares = prev.shares > 0
    ? Math.abs(next.shares - prev.shares) / prev.shares
    : (next.shares === prev.shares ? 0 : Infinity);
  const dNet = Math.abs(next.netPerShare - prev.netPerShare);
  return dShares >= resizeFrac - EPS || dNet >= RESIZE_NET - EPS
    || (isCounted(next) && !isCounted(prev));
}

const absentOf = (p) => (Number.isInteger(p?.absentScans) && p.absentScans > 0 ? p.absentScans : 0);

/**
 * @param {Map<string,{edge?:object,logged:object,absentScans?:number}>} prev
 * @param {Map<string,object>} next
 * @param {{grace?: number, resizeFrac?: number}} [opts]
 * @returns {{opened:object[], resized:object[], closed:object[], absent:Map<string,number>, returned:Set<string>}}
 */
export function diffEdges(prev, next, { grace = 0, resizeFrac = RESIZE_FRAC } = {}) {
  const opened = [], resized = [], closed = [];
  const absent = new Map();
  const returned = new Set();
  for (const [id, n] of next) {
    const p = prev.get(id);
    if (!p) { opened.push(n); continue; }
    if (absentOf(p) > 0) returned.add(id);
    if (isResized(p.logged, n, resizeFrac)) resized.push(n);
  }
  for (const [id, p] of prev) {
    if (next.has(id)) continue;
    const misses = absentOf(p) + 1;
    if (misses <= grace) absent.set(id, misses);
    else closed.push(p.logged);
  }
  return { opened, resized, closed, absent, returned };
}
