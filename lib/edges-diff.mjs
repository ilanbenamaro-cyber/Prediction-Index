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
//
// Resize cooldown (opts.cooldownMs, 0 = off): a resize whose counted status equals the logged state's is held back
// (diff.cooled) while next.computedAt − logged.computedAt < cooldownMs; the baseline is unchanged, so the move is logged
// at the first scan after the window if it still clears the thresholds. A counted-status change is never held, so the
// first counted moment is unchanged. A state without a parseable computedAt is never held.

export const RESIZE_FRAC = 0.25;
export const CAL_RESIZE_FRAC = 0.5;
export const RESIZE_NET = 0.005;
export const CLOSE_GRACE = 2;
/** Resize cooldown (ruling 2026-12-18, PR 2.2b): a resize that keeps the counted status (core/record/value.js isCounted)
 *  of the last logged state is logged at most once per this window per id; a counted-status change is always logged at
 *  once (D35). Measured scan-to-scan with the payloads' computedAt (the logged state's computedAt = when it was logged).
 *  Default 60 min (lib/flags.mjs resizeCooldownMin; prod replay 48 h: 9,636 -> ≈ 2,669 events/day with R2, first
 *  counted moments identical). */
export const RESIZE_COOLDOWN_MS = flags.resizeCooldownMin * 60_000;
import { isCounted } from '../core/record/value.js';
import { flags } from './flags.mjs';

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
 * @param {{grace?: number, resizeFrac?: number, cooldownMs?: number}} [opts]
 * @returns {{opened:object[], resized:object[], closed:object[], absent:Map<string,number>, returned:Set<string>, cooled:string[]}}
 */
export function diffEdges(prev, next, { grace = 0, resizeFrac = RESIZE_FRAC, cooldownMs = 0 } = {}) {
  const opened = [], resized = [], closed = [], cooled = [];
  const absent = new Map();
  const returned = new Set();
  for (const [id, n] of next) {
    const p = prev.get(id);
    if (!p) { opened.push(n); continue; }
    if (absentOf(p) > 0) returned.add(id);
    if (!isResized(p.logged, n, resizeFrac)) continue;
    if (cooldownMs > 0 && isCounted(n) === isCounted(p.logged)) {
      const dt = Date.parse(n.computedAt) - Date.parse(p.logged.computedAt);
      if (Number.isFinite(dt) && dt < cooldownMs) { cooled.push(id); continue; }
    }
    resized.push(n);
  }
  for (const [id, p] of prev) {
    if (next.has(id)) continue;
    const misses = absentOf(p) + 1;
    if (misses <= grace) absent.set(id, misses);
    else closed.push(p.logged);
  }
  return { opened, resized, closed, absent, returned, cooled };
}
