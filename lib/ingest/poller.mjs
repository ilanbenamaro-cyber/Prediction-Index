// lib/ingest/poller.mjs — polling implementation of the ingest interface (see poller.d.mts).
// The one place Polymarket market data enters the edge screener. Any non-2xx, network error or
// malformed JSON rejects the whole call; a partial result is never returned as complete.
import { parseClobTokenIds } from '../../core/fetch.js';
import { feeFnFromSchedule } from './fees.mjs';

const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';
const PAGE_LIMIT = 100;
const BOOKS_BATCH = 500;
const BOOKS_CONCURRENCY = 4;
const MAX_PAGES = 1000;

const MARKET_KEYS = ['id', 'question', 'groupItemTitle', 'description', 'resolutionSource', 'active', 'closed', 'acceptingOrders', 'endDate', 'outcomes'];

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

function trimEvent(ev, fees) {
  const markets = [];
  for (const m of ev.markets ?? []) {
    if (!(m.active && !m.closed && m.acceptingOrders !== false)) continue;
    const tokens = parseClobTokenIds(m);
    if (!tokens) continue;
    const out = {};
    for (const k of MARKET_KEYS) if (m[k] !== undefined) out[k] = m[k];
    out.clobTokenIds = tokens;
    out.feesEnabled = m.feesEnabled;
    out.feeSchedule = m.feeSchedule;
    markets.push(out);
    for (const t of tokens) fees.set(t, { feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule });
  }
  if (markets.length < 2) return null;
  return { id: ev.id, negRisk: ev.negRisk, markets };
}

export function createPoller({ fetchImpl = fetch, userAgent = 'prediction-index/1.0 (edge-screener)' } = {}) {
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

  return { listUniverse, getBooks, feeFnOf };
}
