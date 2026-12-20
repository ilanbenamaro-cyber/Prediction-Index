// lib/ingest/price-history-v2.mjs — the ONE prices-history client (calibration, market-history backfill, v1 script).
//
// Polymarket retired CLOB `GET /prices-history` (every call HTTP 410 since ~2026-12-10). Its replacement is
// data-api `GET /v2/prices-history?token_id=&interval=max&bucket_seconds=` →
// `{ data: [{ timestamp, price, resolution_seconds }], pagination: { limit, offset, has_more, next_cursor } }`.
// Measured 2026-12-18: an aggregate row is stamped at its bucket START and carries the price AT that instant
// (equal to the last fine-grained tick before it); 12 h data is permanent (full depth back to 2022-11); the last
// row is a terminal/"now" tick (`resolution_seconds: 0`) that replaces the final bucket and whose timestamp moves
// with the bucket width; an unknown token answers 200 with empty data. The 1-day buckets are built from the 12 h
// snapshots, so a market that opened before 12:00 UTC gets a "D 00:00" day point that is really the D 12:00
// price — a point the old series never had (21 of 99 measured markets).
//
// So this client asks for the 12 h snapshots and keeps ONLY those stamped exactly at UTC midnight: the SAME
// contract the retired fidelity=1440 call gave downstream (core/ unchanged) — [{t: unix s, p: 0..1}], one point
// per UTC date, the price at 00:00 UTC, ascending. Checked against prod: all 8,743 calibration samples of the
// 2025-11 window and 113/113 sampled 2023–2024 ones are reproduced to the exact price.
import { requestJson, withRetry, USER_AGENT } from './http.mjs';

export const PRICES_HISTORY_URL = 'https://data-api.polymarket.com/v2/prices-history';
export const SNAPSHOT_BUCKET_SECONDS = 43200;
const DAY_SECONDS = 86400;
const ENDPOINT = 'data-api /v2/prices-history';
const DEFAULT_MAX_PAGES = 50; // a page holds up to 10,000 rows (~13 years of 12 h snapshots): >1 page is already rare
// Longer than the shared client's 10 s: one page can carry up to 10,000 rows (a long walk, not a serve path).
const PAGE_TIMEOUT_MS = 30_000;

/** URL of one page of a token's full 12 h snapshot history (cursor = the previous page's next_cursor). */
export function priceHistoryUrl(tokenId, cursor = null) {
  const qs = new URLSearchParams({ token_id: String(tokenId), interval: 'max', bucket_seconds: String(SNAPSHOT_BUCKET_SECONDS) });
  if (cursor != null) qs.set('cursor', String(cursor));
  return `${PRICES_HISTORY_URL}?${qs}`;
}

/** PURE: validate one v2 page. Returns { points: [{t,p,res}], nextCursor }. Throws on anything unexpected. */
export function parsePricesHistoryPage(body) {
  if (!body || typeof body !== 'object') throw new Error(`${ENDPOINT} returned an unexpected body (not an object)`);
  if (!Array.isArray(body.data)) throw new Error(`${ENDPOINT} returned an unexpected body (no data array)`);
  const pg = body.pagination;
  if (!pg || typeof pg !== 'object') throw new Error(`${ENDPOINT} returned an unexpected body (no pagination)`);
  const hasMore = pg.has_more === true;
  const nextCursor = typeof pg.next_cursor === 'string' && pg.next_cursor !== '' ? pg.next_cursor : null;
  if (hasMore && !nextCursor) throw new Error(`${ENDPOINT} returned has_more without next_cursor`);
  const points = body.data.map((row, i) => {
    if (!row || typeof row !== 'object') throw new Error(`${ENDPOINT} row ${i} is not an object`);
    const { timestamp: t, price: p, resolution_seconds: r } = row;
    if (typeof t !== 'number' || !Number.isInteger(t) || t <= 0) throw new Error(`${ENDPOINT} row ${i} has a bad timestamp: ${JSON.stringify(t)}`);
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) throw new Error(`${ENDPOINT} row ${i} has a bad price: ${JSON.stringify(p)}`);
    if (typeof r !== 'number' || !Number.isFinite(r) || r < 0) throw new Error(`${ENDPOINT} row ${i} has a bad resolution_seconds: ${JSON.stringify(r)}`);
    return { t, p, res: r };
  });
  return { points, nextCursor: hasMore ? nextCursor : null };
}

/**
 * PURE: [{t,p,res}] (any order) → [{t,p}] daily, ascending: only aggregate snapshots stamped exactly at 00:00 UTC
 * (terminal/"now" ticks and 12:00 snapshots are dropped). Conflicting duplicate timestamps throw.
 */
export function dailySeries(points) {
  const sorted = [...points].sort((a, b) => a.t - b.t);
  const out = [];
  let prev = null;
  for (const pt of sorted) {
    if (prev && pt.t === prev.t) {
      if (pt.p !== prev.p) throw new Error(`${ENDPOINT} returned conflicting duplicate timestamp ${pt.t} (${prev.p} vs ${pt.p})`);
      continue;
    }
    prev = pt;
    if (!(pt.res > 0) || pt.t % DAY_SECONDS !== 0) continue;
    out.push({ t: pt.t, p: pt.p });
  }
  return out;
}

/**
 * Fetch a token's full daily price history (all pages) → [{t,p}] daily, ascending. [] when the token has no
 * history. Any HTTP error (incl. 404/410), timeout, malformed body or paging anomaly throws: the caller decides
 * whether that is a per-token error (calibration counts it; the backfill degrades the leg).
 */
export async function fetchDailyPriceHistory(
  tokenId,
  { fetchImpl = fetch, userAgent = USER_AGENT, timeoutMs = PAGE_TIMEOUT_MS, retryDelayMs = 1000, tries = 3, maxPages = DEFAULT_MAX_PAGES } = {},
) {
  const all = [];
  const seen = new Set();
  let cursor = null;
  for (let page = 0; page < maxPages; page++) {
    const url = priceHistoryUrl(tokenId, cursor);
    const body = await withRetry(
      () =>
        requestJson(
          fetchImpl,
          ENDPOINT,
          url,
          {
            headers: { 'User-Agent': userAgent, Accept: 'application/json', 'Accept-Encoding': 'gzip' },
          },
          { timeoutMs },
        ),
      { tries, delayMs: retryDelayMs },
    );
    const { points, nextCursor } = parsePricesHistoryPage(body);
    all.push(...points);
    if (!nextCursor) return dailySeries(all);
    if (seen.has(nextCursor)) throw new Error(`${ENDPOINT} repeated next_cursor for token ${tokenId}`);
    seen.add(nextCursor);
    cursor = nextCursor;
  }
  throw new Error(`${ENDPOINT} paging exceeded ${maxPages} pages for token ${tokenId}`);
}
