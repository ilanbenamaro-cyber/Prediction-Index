// lib/ingest/http.mjs — the ingest layer's JSON request + bounded retry (shared by the poller and the
// prices-history client). Any non-2xx, network error or malformed JSON rejects; a partial result is never
// returned as complete.

export async function requestJson(fetchImpl, endpoint, url, init) {
  let res;
  try {
    res = await fetchImpl(url, init);
  } catch (e) {
    throw new Error(`${endpoint} network error: ${e?.message ?? e}`);
  }
  if (!res.ok) throw new Error(`${endpoint} failed with HTTP ${res.status}`);
  try {
    return await res.json();
  } catch (e) {
    throw new Error(`${endpoint} returned malformed JSON (HTTP ${res.status}): ${e?.message ?? e}`);
  }
}

/**
 * Bounded retry for the LONG calibration walks only (a multi-hour backfill meets transient gamma/CLOB 5xx/429).
 * Retries network errors, 429 and 5xx up to `tries` times with linear backoff, then rethrows the last error
 * (fail loud). 4xx other than 429 and malformed bodies are not retried. Phase-1 paths do not use this.
 */
export async function withRetry(fn, { tries = 3, delayMs = 1000 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const msg = String(e?.message ?? e);
      const transient = /network error|HTTP (429|5\d\d)/.test(msg);
      if (!transient || i === tries - 1) throw e;
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw last;
}
