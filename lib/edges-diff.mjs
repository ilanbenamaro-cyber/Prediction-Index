// lib/edges-diff.mjs — pure diff of two edge sets into event lists (no I/O).
// prev = Map<id, { edge, logged }>; next = Map<id, Edge>.
// resized = size (shares) moved >= 25% vs the last LOGGED state (opened/resized), or |Δ netPerShare| >= 0.005,
// or (controller ruling R10, refining O3) the new state is counted (tradable and >= $1) while the logged baseline is not,
// so the signal record sees the earliest counted moment immediately. Moves OUT of counted are not force-logged (the
// thresholds above still apply): the baseline only becomes counted when a counted event is logged, so each id logs at
// most one forced event per uncounted baseline and a flickering signal cannot flood the log.
// Slow drift accumulates against the logged baseline instead of resetting each scan.
// closed carries the last logged edge (and so its logged books); opened/resized carry the new edge.

export const RESIZE_FRAC = 0.25;
export const RESIZE_NET = 0.005;
import { isCounted } from '../core/record/value.js';

const EPS = 1e-9; // float slack so exact-boundary moves count

export function isResized(prev, next) {
  const dShares = prev.shares > 0
    ? Math.abs(next.shares - prev.shares) / prev.shares
    : (next.shares === prev.shares ? 0 : Infinity);
  const dNet = Math.abs(next.netPerShare - prev.netPerShare);
  return dShares >= RESIZE_FRAC - EPS || dNet >= RESIZE_NET - EPS
    || (isCounted(next) && !isCounted(prev));
}

/** @param {Map<string,{edge:object,logged:object}>} prev @param {Map<string,object>} next */
export function diffEdges(prev, next) {
  const opened = [], resized = [], closed = [];
  for (const [id, n] of next) {
    const p = prev.get(id);
    if (!p) opened.push(n);
    else if (isResized(p.logged, n)) resized.push(n);
  }
  for (const [id, p] of prev) if (!next.has(id)) closed.push(p.logged);
  return { opened, resized, closed };
}
