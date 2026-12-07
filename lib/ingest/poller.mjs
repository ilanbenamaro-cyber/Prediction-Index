// lib/ingest/poller.mjs — polling implementation of the ingest interface (see poller.d.mts).
// The one place Polymarket market data enters the edge screener. Any non-2xx, network error or
// malformed JSON rejects the whole call; a partial result is never returned as complete.
import { parseClobTokenIds } from '../../core/fetch.js';
import { feeFnFromSchedule } from './fees.mjs';
import { tagLabels } from '../../core/calibration/category.js';

const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';
const PAGE_LIMIT = 100;
const BOOKS_BATCH = 500;
const BOOKS_CONCURRENCY = 4;
const MAX_PAGES = 1000;
export const GAMMA_IDS_PER_CALL = 50;

const MARKET_KEYS = ['id', 'slug', 'question', 'groupItemTitle', 'description', 'resolutionSource', 'active', 'closed', 'acceptingOrders', 'endDate', 'outcomes', 'volumeNum', 'bestAsk', 'bestBid', 'createdAt', 'startDate'];
// A single-open-market event is kept for calibration only (the structure classifier needs >= 2 legs), so it keeps
// only what calibration reads: descriptions/resolution text are the bulk of the payload (memory, design §5).
const SLIM_KEYS = ['id', 'slug', 'question', 'active', 'closed', 'acceptingOrders', 'endDate', 'outcomes', 'volumeNum', 'bestAsk', 'bestBid'];
const CLOSED_MARKET_KEYS = ['id', 'question', 'outcomes', 'outcomePrices', 'closedTime', 'endDate', 'volumeNum', 'clobTokenIds', 'closed'];

async function requestJson(fetchImpl, endpoint, url, init) {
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
async function withRetry(fn, { tries = 3, delayMs = 1000 } = {}) {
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

function trimEvent(ev, fees) {
  const open = [];
  for (const m of ev.markets ?? []) {
    if (!(m.active && !m.closed && m.acceptingOrders !== false)) continue;
    const tokens = parseClobTokenIds(m);
    if (!tokens) continue;
    open.push({ m, tokens });
  }
  if (open.length === 0) return null;
  const keys = open.length === 1 ? SLIM_KEYS : MARKET_KEYS;
  const markets = open.map(({ m, tokens }) => {
    const out = {};
    for (const k of keys) if (m[k] !== undefined) out[k] = m[k];
    out.clobTokenIds = tokens;
    out.feesEnabled = m.feesEnabled;
    out.feeSchedule = m.feeSchedule;
    for (const t of tokens) fees.set(t, { feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule });
    return out;
  });
  // slug/title are display-only (Polymarket links on the screener); omitted when gamma has none
  const out = { id: ev.id, negRisk: ev.negRisk, tags: tagLabels(ev.tags), markets };
  if (ev.slug) out.slug = ev.slug;
  if (ev.title) out.title = ev.title;
  return out;
}

export function createPoller({ fetchImpl = fetch, userAgent = 'prediction-index/1.0 (edge-screener)', retryDelayMs = 1000 } = {}) {
  const fees = new Map(); // tokenId -> { feesEnabled, feeSchedule }

  async function listUniverse() {
    const events = [];
    let cursor = null;
    const seen = new Set();
    for (let page = 0; page < MAX_PAGES; page++) {
      const qs = new URLSearchParams({ closed: 'false', active: 'true', limit: String(PAGE_LIMIT) });
      if (cursor) qs.set('after_cursor', cursor);
      const body = await requestJson(fetchImpl, 'gamma /events/keyset', `${GAMMA}/events/keyset?${qs}`, {
        headers: { 'User-Agent': userAgent, Accept: 'application/json' },
      });
      if (!body || !Array.isArray(body.events)) throw new Error('gamma /events/keyset returned an unexpected body (no events array)');
      for (const ev of body.events) {
        const t = trimEvent(ev, fees);
        if (t) events.push(t);
      }
      cursor = body.next_cursor || null;
      if (!cursor) return events;
      if (seen.has(cursor)) throw new Error(`gamma /events/keyset repeated next_cursor ${cursor}`);
      seen.add(cursor);
    }
    throw new Error(`gamma /events/keyset paging exceeded ${MAX_PAGES} pages`);
  }

  async function getBooks(tokenIds) {
    const batches = [];
    for (let i = 0; i < tokenIds.length; i += BOOKS_BATCH) batches.push(tokenIds.slice(i, i + BOOKS_BATCH));
    const books = new Map();
    let next = 0;
    let failed = false;
    async function worker() {
      while (!failed && next < batches.length) {
        const batch = batches[next++];
        try {
          const body = await requestJson(fetchImpl, 'clob /books', `${CLOB}/books`, {
            method: 'POST',
            headers: { 'User-Agent': userAgent, Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify(batch.map((t) => ({ token_id: t }))),
          });
          if (!Array.isArray(body)) throw new Error('clob /books returned an unexpected body (not an array)');
          for (const b of body) if (b && b.asset_id != null) books.set(String(b.asset_id), b);
        } catch (e) {
          failed = true;
          throw e;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(BOOKS_CONCURRENCY, batches.length) }, worker));
    return books;
  }

  function feeFnOf(tokenId) {
    return feeFnFromSchedule(fees.get(tokenId));
  }

  const gammaGet = (endpoint, url) => requestJson(fetchImpl, endpoint, url, { headers: { 'User-Agent': userAgent, Accept: 'application/json' } });

  /**
   * Stream resolved markets for calibration (never accumulates pages).
   *  source 'closedEvents': closed events, by event endDate window (endDateMin/endDateMax) or, with closedSince,
   *    newest-closed first, stopping at the first event closed before closedSince;
   *  source 'openEvents': the open walk, keeping only legs already closed (resolved legs of still-open events).
   * @returns {Promise<{events:number, markets:number, pages:number}>}
   */
  async function walkResolvedMarkets({ source, endDateMin, endDateMax, closedSince, onEvent }) {
    if (source !== 'closedEvents' && source !== 'openEvents') throw new Error(`walkResolvedMarkets: unknown source ${source}`);
    const sinceMs = closedSince ? Date.parse(closedSince) : null;
    let cursor = null, pages = 0, nEvents = 0, nMarkets = 0, shrunkPages = 0;
    const seen = new Set();
    for (let page = 0; page < MAX_PAGES * 20; page++) {
      const urlFor = (limit) => {
        const qs = new URLSearchParams(source === 'openEvents'
          ? { closed: 'false', active: 'true', limit: String(limit) }
          : { closed: 'true', limit: String(limit) });
        if (source === 'closedEvents') {
          if (sinceMs !== null) { qs.set('order', 'closedTime'); qs.set('ascending', 'false'); }
          if (endDateMin) qs.set('end_date_min', endDateMin);
          if (endDateMax) qs.set('end_date_max', endDateMax);
        }
        if (cursor) qs.set('after_cursor', cursor);
        return `${GAMMA}/events/keyset?${qs}`;
      };
      // Measured 2026-12-02: some closed-event pages answer 500 at limit=100 every time but 200 at a smaller
      // limit (one event in the page breaks gamma's serializer). Shrink that page only, then continue at 100.
      // If even a 1-event page fails, fail loud — skipping it would silently drop history.
      let body;
      for (const limit of [PAGE_LIMIT, 20, 5, 1]) {
        try {
          body = await withRetry(() => gammaGet('gamma /events/keyset', urlFor(limit)), { delayMs: retryDelayMs });
          if (limit !== PAGE_LIMIT) shrunkPages++;
          break;
        } catch (e) {
          if (limit === 1 || !/HTTP 5\d\d/.test(String(e?.message ?? e))) throw e;
        }
      }
      if (!body || !Array.isArray(body.events)) throw new Error('gamma /events/keyset returned an unexpected body (no events array)');
      pages++;
      for (const ev of body.events) {
        const evClosed = ev.closedTime ? Date.parse(ev.closedTime) : NaN;
        if (sinceMs !== null && Number.isFinite(evClosed) && evClosed < sinceMs) return { events: nEvents, markets: nMarkets, pages, shrunkPages };
        const markets = [];
        for (const m of ev.markets ?? []) {
          if (source === 'openEvents' && m.closed !== true) continue;
          const out = {};
          for (const k of CLOSED_MARKET_KEYS) if (m[k] !== undefined) out[k] = m[k];
          markets.push(out);
        }
        if (!markets.length) continue;
        nEvents++; nMarkets += markets.length;
        await onEvent({ id: String(ev.id), closedTime: ev.closedTime ?? null, tags: tagLabels(ev.tags), markets });
      }
      cursor = body.next_cursor || null;
      if (!cursor) return { events: nEvents, markets: nMarkets, pages, shrunkPages };
      if (seen.has(cursor)) throw new Error(`gamma /events/keyset repeated next_cursor ${cursor}`);
      seen.add(cursor);
    }
    throw new Error('gamma /events/keyset paging exceeded the page limit (resolved walk)');
  }

  /** Daily price history of one token, exactly as received. */
  async function getPriceHistory(tokenId) {
    const qs = new URLSearchParams({ market: String(tokenId), fidelity: '1440', interval: 'max' });
    const body = await withRetry(() => requestJson(fetchImpl, 'clob /prices-history', `${CLOB}/prices-history?${qs}`, {
      headers: { 'User-Agent': userAgent, Accept: 'application/json' },
    }), { delayMs: retryDelayMs });
    if (!body || !Array.isArray(body.history)) throw new Error('clob /prices-history returned an unexpected body (no history array)');
    return body.history;
  }

  /** Market + its event id and tags (market page). null when gamma does not know the market. */
  async function getMarketContext(marketId) {
    const list = await gammaGet('gamma /markets', `${GAMMA}/markets?${new URLSearchParams({ id: String(marketId) })}`);
    const market = Array.isArray(list) ? list[0] : null;
    if (!market) return null;
    const eventId = market.events?.[0]?.id ?? null;
    let tags = [];
    if (eventId != null) {
      const ev = await gammaGet('gamma /events', `${GAMMA}/events/${encodeURIComponent(String(eventId))}`);
      tags = tagLabels(ev?.tags);
    }
    return { market, eventId: eventId == null ? null : String(eventId), tags };
  }

  /**
   * Closed markets by id (the scorer's resolution lookup). Gamma /markets answers only open markets unless
   * closed=true (measured 2026-12-07), so closed=true is always sent. Ids not returned are absent from the map.
   */
  async function getClosedMarkets(ids) {
    const out = new Map();
    for (let i = 0; i < ids.length; i += GAMMA_IDS_PER_CALL) {
      const batch = ids.slice(i, i + GAMMA_IDS_PER_CALL);
      const qs = new URLSearchParams({ closed: 'true', limit: String(batch.length) });
      for (const id of batch) qs.append('id', String(id));
      const body = await withRetry(() => gammaGet('gamma /markets', `${GAMMA}/markets?${qs}`), { delayMs: retryDelayMs });
      if (!Array.isArray(body)) throw new Error('gamma /markets returned an unexpected body (not an array)');
      for (const m of body) if (m && m.id != null) out.set(String(m.id), m);
    }
    return out;
  }

  return { listUniverse, getBooks, feeFnOf, walkResolvedMarkets, getPriceHistory, getMarketContext, getClosedMarkets };
}
