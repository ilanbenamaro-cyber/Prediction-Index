// lib/rate-limit.mjs — an in-memory sliding-window rate limiter (PR 6.3, the CSV exports).
//
// PER INSTANCE, NOT GLOBAL: the counts live in this server process's memory. On Vercel each warm function instance has
// its own map and a cold start begins empty, so a user hitting N instances can get up to N × limit per window. It is a
// courtesy brake against a runaway script or a double-clicking user, not a security boundary; the real cost bound is
// that every export reads the same cached data the pages read. A shared limit would need a store (Redis/Upstash, O7).
//
// Sliding log: each key keeps the timestamps of its allowed requests in the last `windowMs`; a request is allowed while
// fewer than `limit` remain. Denied requests are not recorded (a client that keeps retrying is not locked out longer).
// Memory is bounded: a key's log never exceeds `limit` entries, and once the map holds `maxKeys` keys, keys whose
// newest entry is outside the window are dropped before a new key is added (if every key is live, the oldest-inserted
// key is evicted: that user's window restarts, which errs on the side of serving).

/**
 * @param {{limit: number, windowMs: number, maxKeys?: number, now?: () => number}} opts
 * @returns {{take: (key: string) => {ok: true, remaining: number} | {ok: false, retryAfterS: number}, size: () => number}}
 */
export function createRateLimiter({ limit, windowMs, maxKeys = 10_000, now = Date.now }) {
  if (!(Number.isInteger(limit) && limit > 0)) throw new Error(`rate-limit: limit must be a positive integer (got ${limit})`);
  if (!(windowMs > 0)) throw new Error(`rate-limit: windowMs must be positive (got ${windowMs})`);
  /** @type {Map<string, number[]>} */
  const hits = new Map();

  const prune = (log, t) => {
    while (log.length && log[0] <= t - windowMs) log.shift();
    return log;
  };

  function makeRoom(t) {
    if (hits.size < maxKeys) return;
    for (const [k, log] of hits) if (prune(log, t).length === 0) hits.delete(k);
    if (hits.size >= maxKeys) hits.delete(hits.keys().next().value);
  }

  return {
    take(key) {
      const t = now();
      let log = hits.get(key);
      if (log) prune(log, t);
      else {
        makeRoom(t);
        log = [];
        hits.set(key, log);
      }
      if (log.length >= limit) {
        // the oldest allowed request leaves the window at log[0] + windowMs
        return { ok: false, retryAfterS: Math.max(1, Math.ceil((log[0] + windowMs - t) / 1000)) };
      }
      log.push(t);
      return { ok: true, remaining: limit - log.length };
    },
    size: () => hits.size,
  };
}
