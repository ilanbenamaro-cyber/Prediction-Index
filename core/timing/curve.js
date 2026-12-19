// Implied timing curve for a proven deadline ladder: cumulative F(t) per leg (isotonic,
// NON-DECREASING in time), the probability that lands in each window between dates, the
// median window, a bid/ask median band, and order breaks. Pure; labels/copy live elsewhere.
import { pava, spreadWeight } from '../stats.js';
import { isBoundSource, boundSide } from '../confidence.js';

const ORDER_BREAK = 0.005; // more than 0.5 pp on raw probabilities of adjacent priced legs (1e-9 float slack at the edge)
const MEDIAN_AT = 0.5;

/** @typedef {Record<string, any>} CurveLeg  one priced leg of a proven ladder: { id, label, deadline:{iso,ms}, raw, bid, ask, … } */
/** @typedef {Record<string, any>} Timing  the derived.timing block (schema-validated) */

// 1.21.0 (DQ P2-1): PAVA weight = 1 / max(spread, 1 tick) (core/stats.js spreadWeight); a leg with no two-sided quote
// (settled, last-trade, one-sided) weighs 1, the widest possible spread. Was lifetime $ volume.
const weightOf = (l) => spreadWeight(l.bid, l.ask);
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const r9 = (x) => Math.round(x * 1e9) / 1e9;

// pava() enforces non-increasing; time wants non-decreasing, so run it over the reversed sequence.
function nonDecreasing(values, weights) {
  return pava([...values].reverse(), [...weights].reverse()).reverse();
}

// First window whose cumulative F reaches 0.5; F.length (past the last real date) = beyond_last.
function medianIndex(F) {
  const i = F.findIndex((f) => f >= MEDIAN_AT);
  return i === -1 ? F.length : i;
}

/**
 * @param {CurveLeg[]} legs  { id, label, deadline:{iso,ms}, raw, bid, ask, volume, midpoint_source, settled }
 * @param {number} _fetchedAtMs  accepted for the caller's contract; the curve does not depend on it
 * @returns {Timing}
 */
export function buildTiming(legs, _fetchedAtMs) {
  const sorted = [...legs].sort((a, b) => a.deadline.ms - b.deadline.ms);
  // A settled-'no' leg is a priced leg with raw 0 (it did not happen by that date).
  const rawOf = (l) => (l.settled === 'no' ? 0 : l.raw);
  // R8 (1.19.0): a live leg quoted on one side of the book is a bound, not a point: it is left out of the PAVA fit
  // (and so of the windows and median) when at least two point-priced legs remain, and marked bound_only.
  const isBound = (l) => l.settled == null && rawOf(l) != null && isBoundSource(l.midpoint_source);
  const allPriced = sorted.filter((l) => rawOf(l) != null);
  const points = allPriced.filter((l) => !isBound(l));
  const priced = points.length >= 2 ? points : allPriced;
  /** @type {Timing} */
  const out = { legs: sorted.map((l) => (isBound(l) ? { ...l, bound_only: boundSide(l.midpoint_source) } : { ...l })) };

  const yes = sorted.find((l) => l.settled === 'yes');
  if (yes) {
    out.happened = { by: yes.deadline.iso };
    return out;
  }
  if (priced.length < 2) return out;

  const adj = nonDecreasing(priced.map(rawOf), priced.map(weightOf));
  const adjById = new Map(priced.map((l, i) => [l.id, adj[i]]));
  out.legs = out.legs.map((l) => (adjById.has(l.id) ? { ...l, adjusted_probability: adjById.get(l.id) } : l));

  // Order breaks: adjacent priced legs, raw.
  const breaks = [];
  for (let i = 1; i < priced.length; i++) {
    const gap = rawOf(priced[i - 1]) - rawOf(priced[i]);
    if (gap > ORDER_BREAK + 1e-9) breaks.push({ earlier: priced[i - 1].id, later: priced[i].id, gap });
  }
  if (breaks.length) out.order_breaks = breaks;

  // Windows start after the latest settled-'no' leg (those dates are already known to have passed).
  let start = -1;
  priced.forEach((l, i) => { if (l.settled === 'no') start = i; });
  const live = priced.slice(start + 1);
  const F = adj.slice(start + 1);
  if (live.length === 0) return out; // nothing live to place: legs only
  const windows = [];
  let prevF = 0;
  let prevIso = start >= 0 ? priced[start].deadline.iso : null;
  // 1.21.0 (DQ P2-2): each window carries the range its raw quotes allow, [bidᵢ − askᵢ₋₁, askᵢ − bidᵢ₋₁] clamped to
  // [0, 1] (the cumulative before the first live window is 0: nothing, or a settled-'no' date); the open-ended last
  // window is [1 − ask_last, 1 − bid_last]. Omitted when a needed bid or ask is missing (never filled in).
  const quote = (l) => (l.bid != null && l.ask != null ? { bid: l.bid, ask: l.ask } : null);
  let prevQ = { bid: 0, ask: 0 };
  const boundsOf = (q, pq) => (q && pq ? { low: r9(clamp01(q.bid - pq.ask)), high: r9(clamp01(q.ask - pq.bid)) } : null);
  live.forEach((l, i) => {
    const q = quote(l);
    const b = boundsOf(q, prevQ);
    windows.push({ from: prevIso, to: l.deadline.iso, probability: F[i] - prevF, ...(b ? { bounds: b } : {}) });
    prevF = F[i];
    prevIso = l.deadline.iso;
    prevQ = q;
  });
  const lastB = boundsOf({ bid: 1, ask: 1 }, prevQ);
  windows.push({ from: prevIso, to: null, probability: 1 - prevF, ...(lastB ? { bounds: lastB } : {}) });
  out.windows = windows;

  const mi = medianIndex(F);
  out.median = mi >= F.length ? { beyond_last: true } : { window_index: mi };

  // Median band: needs a bid and an ask on every live priced leg (settled-'no' legs are not in `live`).
  const bidOk = live.every((l) => l.bid != null && l.ask != null);
  if (bidOk) {
    const w = live.map(weightOf);
    const bidF = nonDecreasing(live.map((l) => l.bid), w);
    const askF = nonDecreasing(live.map((l) => l.ask), w);
    out.band = { low_index: medianIndex(askF), high_index: medianIndex(bidF) };
  }
  return out;
}
