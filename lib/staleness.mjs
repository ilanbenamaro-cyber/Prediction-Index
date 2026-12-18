// lib/staleness.mjs — the ONE staleness rule (D28: a quote older than 3 min is never tradable). PURE and client-safe
// (no imports, no env): the server view models (screener/opportunities/edge/calibration formatters) and the client
// LiveQuote island run this same function, so a quote ages identically on both sides.

/** A quote older than this is not actionable: shown as stale, never as tradable. */
export const STALE_MS = 3 * 60_000;

/** True when computedAt is unparseable or strictly older than STALE_MS at nowMs. */
export function isStale(computedAt, nowMs = Date.now()) {
  const t = Date.parse(computedAt ?? '');
  return !Number.isFinite(t) || nowMs - t > STALE_MS;
}
