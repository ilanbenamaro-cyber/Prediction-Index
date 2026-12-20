// test/price-history-v2.test.js — the data-api v2 prices-history client (lib/ingest/price-history-v2.mjs).
//
// Polymarket retired CLOB /prices-history (HTTP 410, 2026-12). Every caller (calibration via the poller,
// the market-history backfill, the legacy v1 script) now goes through ONE client that returns the SAME
// normalized contract the old fidelity=1440 call gave downstream: [{t,p}], one point per UTC date, ascending,
// the price AT 00:00 UTC of the date (gotcha 10). Hermetic: fetch is injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRICES_HISTORY_URL,
  SNAPSHOT_BUCKET_SECONDS,
  priceHistoryUrl,
  parsePricesHistoryPage,
  dailySeries,
  fetchDailyPriceHistory,
} from '../lib/ingest/price-history-v2.mjs';

const D = 86400;
const H = 43200;
const T0 = 1704412800; // 2024-01-05T00:00:00Z
const pt = (timestamp, price, resolution_seconds = H) => ({ timestamp, price, resolution_seconds });
const page = (data, pagination = { limit: 10000, offset: 0, has_more: false, next_cursor: null }) => ({ data, pagination });

function res(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

test('URL: the data-api v2 endpoint, token_id + interval=max + 12 h snapshots; cursor appended when paging', () => {
  assert.equal(PRICES_HISTORY_URL, 'https://data-api.polymarket.com/v2/prices-history');
  assert.equal(SNAPSHOT_BUCKET_SECONDS, 43200);
  assert.equal(priceHistoryUrl('123'), 'https://data-api.polymarket.com/v2/prices-history?token_id=123&interval=max&bucket_seconds=43200');
  assert.equal(
    priceHistoryUrl('123', 'a+b/c='),
    'https://data-api.polymarket.com/v2/prices-history?token_id=123&interval=max&bucket_seconds=43200&cursor=a%2Bb%2Fc%3D',
  );
  assert.ok(!priceHistoryUrl('1').includes('clob.polymarket.com'));
});

test('parse: data rows → {t,p,res}; pagination → nextCursor (null on the last page)', () => {
  assert.deepEqual(parsePricesHistoryPage(page([pt(T0, 0.5, H), pt(T0 + H, 0.405, H)])), {
    points: [
      { t: T0, p: 0.5, res: H },
      { t: T0 + H, p: 0.405, res: H },
    ],
    nextCursor: null,
  });
  assert.deepEqual(parsePricesHistoryPage(page([], { limit: 1, offset: 0, has_more: true, next_cursor: 'C1' })), { points: [], nextCursor: 'C1' });
  assert.deepEqual(parsePricesHistoryPage(page([])), { points: [], nextCursor: null }); // unknown token: 200 + empty
});

test('parse: fails LOUD on an unexpected body', () => {
  assert.throws(() => parsePricesHistoryPage(null), /unexpected body/);
  assert.throws(() => parsePricesHistoryPage({ history: [{ t: 1, p: 0.5 }] }), /no data array/); // the retired CLOB shape
  assert.throws(() => parsePricesHistoryPage({ data: [] }), /no pagination/);
  assert.throws(() => parsePricesHistoryPage(page([], { has_more: true, next_cursor: null })), /has_more without next_cursor/);
  assert.throws(() => parsePricesHistoryPage(page([{ timestamp: 'x', price: 0.5, resolution_seconds: H }])), /timestamp/);
  assert.throws(() => parsePricesHistoryPage(page([{ timestamp: T0, price: '0.5', resolution_seconds: H }])), /price/);
  assert.throws(() => parsePricesHistoryPage(page([pt(T0, 1.2)])), /price/);
  assert.throws(() => parsePricesHistoryPage(page([pt(T0, -0.1)])), /price/);
  assert.throws(() => parsePricesHistoryPage(page([{ timestamp: T0, price: 0.5 }])), /resolution_seconds/);
  assert.throws(() => parsePricesHistoryPage(page([null])), /row/);
});

const s = (t, p, res = H) => ({ t, p, res });

test('daily: the UTC-midnight snapshot of each date, ascending; unsorted input sorted', () => {
  const out = dailySeries([s(T0 + 2 * D, 0.3), s(T0, 0.1), s(T0 + H, 0.15), s(T0 + D, 0.2), s(T0 + D + H, 0.25)]);
  assert.deepEqual(out, [
    { t: T0, p: 0.1 },
    { t: T0 + D, p: 0.2 },
    { t: T0 + 2 * D, p: 0.3 },
  ]);
  assert.deepEqual(dailySeries([]), []);
});

test('daily: a creation-day 12:00 snapshot is NOT a 00:00 point (the old series had none that day)', () => {
  // market opened 01:01 UTC: the API's first snapshot is D 12:00 → the series starts at D+1 00:00, as the old one did
  assert.deepEqual(dailySeries([s(T0 + H, 0.425), s(T0 + D, 0.235), s(T0 + D + H, 0.055)]), [{ t: T0 + D, p: 0.235 }]);
});

test('daily: terminal / "now" ticks (resolution 0) are dropped — their timestamp moves with the bucket width', () => {
  assert.deepEqual(dailySeries([s(T0, 0.58), s(T0 + H, 0.9985), s(T0 + D, 1, 0)]), [{ t: T0, p: 0.58 }]); // resolved token
  assert.deepEqual(dailySeries([s(T0, 0.0175), s(T0 + H, 0.0165), s(T0 + D + 61_690, 0.0135, 0)]), [{ t: T0, p: 0.0175 }]); // open token
});

test('daily: identical duplicate timestamps collapse; conflicting duplicates fail loud', () => {
  assert.deepEqual(dailySeries([s(T0, 0.5), s(T0, 0.5)]), [{ t: T0, p: 0.5 }]);
  assert.throws(() => dailySeries([s(T0, 0.5), s(T0, 0.6)]), /conflicting duplicate/);
});

test('fetch: sends User-Agent + gzip + timeout signal, returns the daily series', async () => {
  const f = fakeFetch(() => res(page([pt(T0 + D, 0.2), pt(T0, 0.1), pt(T0 + H, 0.15), pt(T0 + D + 50_000, 0.3, 0)])));
  const out = await fetchDailyPriceHistory('42', { fetchImpl: f, userAgent: 'ua/1' });
  assert.deepEqual(out, [
    { t: T0, p: 0.1 },
    { t: T0 + D, p: 0.2 },
  ]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, priceHistoryUrl('42'));
  assert.equal(f.calls[0].init.headers['User-Agent'], 'ua/1');
  assert.equal(f.calls[0].init.headers['Accept-Encoding'], 'gzip');
  assert.ok(f.calls[0].init.signal, 'a timeout signal is attached');
});

test('fetch: follows next_cursor across pages; repeated cursor and runaway paging fail loud', async () => {
  const f = fakeFetch((url) => {
    if (!url.includes('cursor=')) return res(page([pt(T0, 0.1)], { limit: 1, offset: 0, has_more: true, next_cursor: 'C1' }));
    if (url.includes('cursor=C1')) return res(page([pt(T0 + D, 0.2)], { limit: 1, offset: 1, has_more: true, next_cursor: 'C2' }));
    return res(page([pt(T0 + 2 * D, 0.3)], { limit: 1, offset: 2, has_more: false, next_cursor: null }));
  });
  assert.deepEqual(
    (await fetchDailyPriceHistory('1', { fetchImpl: f })).map((x) => x.p),
    [0.1, 0.2, 0.3],
  );
  assert.equal(f.calls.length, 3);
  assert.match(f.calls[2].url, /token_id=1&interval=max&bucket_seconds=43200&cursor=C2$/);

  const loop = fakeFetch(() => res(page([pt(T0, 0.1)], { limit: 1, offset: 0, has_more: true, next_cursor: 'SAME' })));
  await assert.rejects(fetchDailyPriceHistory('1', { fetchImpl: loop }), /repeated next_cursor/);
  let n = 0;
  const runaway = fakeFetch(() => res(page([], { limit: 1, offset: 0, has_more: true, next_cursor: `C${n++}` })));
  await assert.rejects(fetchDailyPriceHistory('1', { fetchImpl: runaway, maxPages: 3 }), /exceeded 3 pages/);
});

test('fetch: unknown token (200 + empty data) → [] (no_history downstream, not an error)', async () => {
  assert.deepEqual(await fetchDailyPriceHistory('nope', { fetchImpl: fakeFetch(() => res(page([]))) }), []);
});

test('fetch: retry policy — 5xx/429/network retried (bounded), 4xx incl. 410 is NOT, then fail loud', async () => {
  const f500 = fakeFetch(() => res({}, 500));
  await assert.rejects(fetchDailyPriceHistory('1', { fetchImpl: f500, retryDelayMs: 0 }), /prices-history failed with HTTP 500/);
  assert.equal(f500.calls.length, 3);
  const f429 = fakeFetch((u, i, n) => (n === 1 ? res({}, 429) : res(page([pt(T0, 0.5)]))));
  assert.deepEqual(await fetchDailyPriceHistory('1', { fetchImpl: f429, retryDelayMs: 0 }), [{ t: T0, p: 0.5 }]);
  const f410 = fakeFetch(() => res({ error: 'retired' }, 410));
  await assert.rejects(fetchDailyPriceHistory('1', { fetchImpl: f410, retryDelayMs: 0 }), /HTTP 410/);
  assert.equal(f410.calls.length, 1);
  const net = fakeFetch(() => {
    throw new Error('ECONNRESET');
  });
  await assert.rejects(fetchDailyPriceHistory('1', { fetchImpl: net, retryDelayMs: 0 }), /network error: ECONNRESET/);
  assert.equal(net.calls.length, 3);
  const bad = fakeFetch(() => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError('Unexpected token');
    },
  }));
  await assert.rejects(fetchDailyPriceHistory('1', { fetchImpl: bad, retryDelayMs: 0 }), /malformed JSON/);
  assert.equal(bad.calls.length, 1);
  await assert.rejects(fetchDailyPriceHistory('1', { fetchImpl: fakeFetch(() => res({ history: [] })) }), /no data array/);
});
