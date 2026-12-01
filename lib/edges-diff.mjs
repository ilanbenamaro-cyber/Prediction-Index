// lib/edges-diff.mjs — pure diff of two edge sets into event lists (no I/O).
// resized = size (shares) moved >= 25% vs the previous scan, or |Δ netPerShare| >= 0.005.
// closed edges carry the PREVIOUS edge (the last state we knew); opened/resized carry the new one.

export const RESIZE_FRAC = 0.25;
export const RESIZE_NET = 0.005;
const EPS = 1e-9; // float slack so exact-boundary moves count

export function isResized(prev, next) {
  const dShares = prev.shares > 0
    ? Math.abs(next.shares - prev.shares) / prev.shares
    : (next.shares === prev.shares ? 0 : Infinity);
  const dNet = Math.abs(next.netPerShare - prev.netPerShare);
  return dShares >= RESIZE_FRAC - EPS || dNet >= RESIZE_NET - EPS;
}

/** @param {Map<string,object>} prev @param {Map<string,object>} next */
export function diffEdges(prev, next) {
  const opened = [], resized = [], closed = [];
  for (const [id, n] of next) {
    const p = prev.get(id);
    if (!p) opened.push(n);
    else if (isResized(p, n)) resized.push(n);
  }
  for (const [id, p] of prev) if (!next.has(id)) closed.push(p);
  return { opened, resized, closed };
}
