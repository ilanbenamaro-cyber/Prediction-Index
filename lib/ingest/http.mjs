// lib/ingest/http.mjs — THE HTTP client for Polymarket (gamma, CLOB, data-api). Every server path goes through here:
// the poller (universe walk, /books, calibration walks), the prices-history client, the market backfill, and core/'s
// fetchers via the injected transport (createHttpTransport, installed by ./core-transport.mjs; core/ itself never
// touches the network — D3).
//
// One policy: a 10 s timeout per attempt (it covers the body read too), one User-Agent, `Accept-Encoding: gzip`. Any
// non-2xx, network error, timeout or malformed JSON rejects; a partial result is never returned as complete.
// requestJsonRetry adds ONE retry on 5xx/429 inside the caller's budget (Retry-After respected when it fits).

export const USER_AGENT = 'prediction-index/1.0';
export const DEFAULT_TIMEOUT_MS = 10_000;
/** Whole-call budget of requestJsonRetry (first attempt + wait + retry). */
export const DEFAULT_BUDGET_MS = 20_000;
/** Wait before the single retry when the upstream sends no Retry-After. */
export const DEFAULT_RETRY_DELAY_MS = 500;
/** A retry is only worth sending if it has at least this long to run inside the budget. */
const MIN_ATTEMPT_MS = 1_000;

/** A non-2xx answer. `status` and `retryAfterMs` (null when absent/unparseable) drive requestJsonRetry. Its name
 *  stays "Error" so String(e) reads exactly as before. */
export class HttpError extends Error {
  /** @param {string} message @param {{ status?: number, retryAfterMs?: number|null }} [opts] */
  constructor(message, { status, retryAfterMs = null } = {}) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Retry-After (delta-seconds or HTTP-date) → ms, or null. */
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const at = Date.parse(s);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

const msgOf = (e) => e?.message ?? e;

/** @typedef {{ endpoint?: string, url?: string, res?: any, error?: any, timeoutMs?: number }} ErrorCtx */
/** @typedef {{ http: (c: ErrorCtx) => string, network: (c: ErrorCtx) => any, timeout: (c: ErrorCtx) => Error, json: (c: ErrorCtx) => any }} ErrorShapes */

/** Error messages of the ingest layer (endpoint-labelled; withRetry and the tests match on them).
 *  @type {ErrorShapes} */
export const INGEST_ERRORS = {
  http: ({ endpoint, res }) => `${endpoint} failed with HTTP ${res.status}`,
  network: ({ endpoint, error }) => new Error(`${endpoint} network error: ${msgOf(error)}`),
  timeout: ({ endpoint, timeoutMs }) => new Error(`${endpoint} network error: timed out after ${timeoutMs} ms`),
  json: ({ endpoint, res, error }) => new Error(`${endpoint} returned malformed JSON (HTTP ${res.status}): ${msgOf(error)}`),
};

/**
 * One attempt: GET/POST `url`, parse JSON. Default headers (User-Agent, Accept, Accept-Encoding: gzip) are merged
 * UNDER init.headers. The timeout aborts the request AND the body read. `errors` shapes the thrown messages.
 * @param {Function} fetchImpl @param {string} endpoint @param {string} url @param {object} [init]
 * @param {{ timeoutMs?: number, errors?: ErrorShapes, now?: () => number }} [opts]
 */
export async function requestJson(fetchImpl, endpoint, url, init = {}, { timeoutMs = DEFAULT_TIMEOUT_MS, errors = INGEST_ERRORS, now = Date.now } = {}) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort(new Error(`timed out after ${timeoutMs} ms`));
  }, timeoutMs);
  const onAbort = () => ctrl.abort(init.signal.reason);
  if (init.signal) {
    if (init.signal.aborted) ctrl.abort(init.signal.reason);
    else init.signal.addEventListener('abort', onAbort, { once: true });
  }
  const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json', 'Accept-Encoding': 'gzip', ...(init.headers ?? {}) };
  // A fetch that ignores the signal (or a hung body) still loses the race at the deadline.
  const deadline = new Promise((_, reject) => ctrl.signal.addEventListener('abort', () => reject(ctrl.signal.reason), { once: true }));
  deadline.catch(() => {});
  try {
    let res;
    try {
      res = await Promise.race([fetchImpl(url, { ...init, headers, signal: ctrl.signal }), deadline]);
    } catch (e) {
      throw timedOut ? errors.timeout({ endpoint, url, timeoutMs }) : errors.network({ endpoint, url, error: e });
    }
    if (!res.ok) {
      const retryAfterMs = parseRetryAfter(res.headers?.get?.('retry-after'), now());
      throw new HttpError(errors.http({ endpoint, url, res }), { status: res.status, retryAfterMs });
    }
    try {
      return await Promise.race([res.json(), deadline]);
    } catch (e) {
      throw timedOut ? errors.timeout({ endpoint, url, timeoutMs }) : errors.json({ endpoint, url, res, error: e });
    }
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener?.('abort', onAbort);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const retriable = (e) => e instanceof HttpError && (e.status === 429 || (e.status >= 500 && e.status <= 599));

/**
 * requestJson with ONE retry on HTTP 5xx/429, inside `budgetMs` (measured from the first attempt). The wait is the
 * upstream's Retry-After when given, else `retryDelayMs`; when the wait plus a minimal attempt does not fit in what
 * is left of the budget, the first error is thrown (fail loud, never a silent overrun). The retry's timeout is cut to
 * the remaining budget. Network errors, timeouts, other 4xx and malformed bodies are not retried here.
 * @param {Function} fetchImpl @param {string} endpoint @param {string} url @param {object} [init]
 * @param {{ timeoutMs?: number, budgetMs?: number, retryDelayMs?: number, errors?: ErrorShapes, now?: () => number }} [opts]
 */
export async function requestJsonRetry(
  fetchImpl,
  endpoint,
  url,
  init = {},
  { timeoutMs = DEFAULT_TIMEOUT_MS, budgetMs = DEFAULT_BUDGET_MS, retryDelayMs = DEFAULT_RETRY_DELAY_MS, errors = INGEST_ERRORS, now = Date.now } = {},
) {
  const start = now();
  try {
    return await requestJson(fetchImpl, endpoint, url, init, { timeoutMs: Math.min(timeoutMs, budgetMs), errors, now });
  } catch (e) {
    if (!retriable(e)) throw e;
    const wait = e.retryAfterMs ?? retryDelayMs;
    const left = budgetMs - (now() - start) - wait;
    if (left < MIN_ATTEMPT_MS) throw e;
    if (wait > 0) await sleep(wait);
    return requestJson(fetchImpl, endpoint, url, init, { timeoutMs: Math.min(timeoutMs, left), errors, now });
  }
}

/**
 * Bounded retry for the LONG calibration walks only (a multi-hour backfill meets transient gamma/CLOB 5xx/429).
 * Retries network errors (incl. timeouts), 429 and 5xx up to `tries` times with linear backoff, then rethrows the
 * last error (fail loud). 4xx other than 429 and malformed bodies are not retried.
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
      if (delayMs > 0) await sleep(delayMs * (i + 1));
    }
  }
  throw last;
}

/**
 * core/'s error messages, kept byte-identical to the pre-transport core/fetch.js: an HTTP failure reads
 * `<url> → <status> <statusText>` (lib/serve-market.statusFor maps `→ \d{3}` to 502); network and JSON errors
 * propagate unchanged. A timeout (new) names the url.
 * @type {ErrorShapes}
 */
const CORE_ERRORS = {
  http: ({ url, res }) => `${url} → ${res.status} ${res.statusText}`,
  network: ({ error }) => error,
  timeout: ({ url, timeoutMs }) => new Error(`${url} timed out after ${timeoutMs} ms`),
  json: ({ error }) => error,
};

/**
 * The `{ getJson, postJson }` transport core/fetch.js is given (setHttpTransport). `fetchImpl` defaults to the
 * global fetch looked up AT CALL TIME, so a test that swaps globalThis.fetch still drives it.
 */
export function createHttpTransport({
  fetchImpl = (url, init) => globalThis.fetch(url, init),
  userAgent = USER_AGENT,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  budgetMs = DEFAULT_BUDGET_MS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  now = Date.now,
} = {}) {
  const opts = { timeoutMs, budgetMs, retryDelayMs, errors: CORE_ERRORS, now };
  return {
    getJson: (url) => requestJsonRetry(fetchImpl, url, url, { headers: { 'User-Agent': userAgent } }, opts),
    postJson: (url, body) =>
      requestJsonRetry(
        fetchImpl,
        url,
        url,
        {
          method: 'POST',
          headers: { 'User-Agent': userAgent, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        opts,
      ),
  };
}
