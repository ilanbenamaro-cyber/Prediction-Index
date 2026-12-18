import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPoller, GAMMA_IDS_PER_CALL } from '../lib/ingest/poller.mjs';
import { feeFnFromSchedule } from '../lib/ingest/fees.mjs';
import { USER_AGENT } from '../lib/ingest/http.mjs';

const mk = (id, tok, extra = {}) => ({
  id, question: `q${id}`, groupItemTitle: `g${id}`, description: 'd', resolutionSource: 'r',
  active: true, closed: false, acceptingOrders: true, endDate: '2027-01-01',
  clobTokenIds: JSON.stringify(tok), outcomes: '["Yes","No"]', junk: 'x'.repeat(10),
  feesEnabled: false, ...extra,
});
const ev = (id, markets) => ({ id, negRisk: true, title: 'drop me', markets });

function res(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => { calls.push({ url: String(url), init }); return handler(String(url), init, calls.length); };
  fn.calls = calls;
  return fn;
}

test('listUniverse follows next_cursor, stops only when absent (short page with cursor continues)', async () => {
  const f = fakeFetch((url) => {
    if (!url.includes('after_cursor')) return res({ events: [ev('1', [mk('a', ['t1', 't2']), mk('b', ['t3', 't4'])])], next_cursor: 'C1' });
    if (url.includes('after_cursor=C1')) return res({ events: [], next_cursor: 'C2' });
    return res({ events: [ev('2', [mk('c', ['t5']), mk('d', ['t6'])])] });
  });
  const out = await createPoller({ fetchImpl: f }).listUniverse();
  assert.deepEqual(out.map((e) => e.id), ['1', '2']);
  assert.equal(f.calls.length, 3);
  assert.match(f.calls[0].url, /gamma-api\.polymarket\.com\/events\/keyset\?/);
  assert.match(f.calls[0].url, /closed=false/);
  assert.match(f.calls[0].url, /active=true/);
  assert.match(f.calls[0].url, /limit=100/);
});

test('listUniverse keeps single-open-leg events slim (calibration), drops closed/non-accepting legs; trims fields; parses tokens', async () => {
  const f = fakeFetch(() => res({ events: [
    ev('single', [mk('a', ['t1'])]),
    ev('oneclosed', [mk('a', ['t1']), mk('b', ['t2'], { closed: true })]),
    ev('notaccepting', [mk('a', ['t1']), mk('b', ['t2'], { acceptingOrders: false })]),
    ev('notokens', [mk('a', ['t1']), { ...mk('b', []), clobTokenIds: undefined }]),
    ev('ok', [mk('a', ['t1', 't2'], { feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } }), mk('b', ['t3', 't4']), mk('c', ['t5'], { closed: true })]),
  ] }));
  const all = await createPoller({ fetchImpl: f }).listUniverse();
  // phase 2 (calibration): events with ONE open leg are now kept, slim (no description/resolution text)
  assert.deepEqual(all.map((x) => x.id), ['single', 'oneclosed', 'notaccepting', 'notokens', 'ok']);
  for (const x of all.slice(0, 4)) {
    assert.equal(x.markets.length, 1);
    assert.equal(x.markets[0].description, undefined);
    assert.equal(x.markets[0].resolutionSource, undefined);
    assert.equal(x.markets[0].question, 'qa');
  }
  const out = all.filter((x) => x.markets.length >= 2);
  assert.equal(out.length, 1);
  const e = out[0];
  assert.equal(e.id, 'ok');
  assert.equal(e.markets[0].description, 'd'); // multi-leg events keep every field phase 1 reads
  assert.equal(e.negRisk, true);
  assert.equal(e.title, 'drop me'); // kept since 2026-12 for screener links/titles (display only)
  assert.equal(e.markets.length, 2);
  assert.deepEqual(e.markets[0].clobTokenIds, ['t1', 't2']);
  assert.equal(e.markets[0].junk, undefined);
  assert.equal(e.markets[0].feesEnabled, true);
  assert.deepEqual(e.markets[0].feeSchedule, { rate: 0.05, exponent: 1, takerOnly: true });
  assert.equal(e.markets[0].groupItemTitle, 'g' + 'a');
});

test('sends User-Agent (default and overridden)', async () => {
  const f = fakeFetch(() => res({ events: [] }));
  await createPoller({ fetchImpl: f }).listUniverse();
  assert.equal(f.calls[0].init.headers['User-Agent'], USER_AGENT); // the ONE shared UA
  assert.equal(f.calls[0].init.headers['Accept-Encoding'], 'gzip');
  const g = fakeFetch(() => res([]));
  await createPoller({ fetchImpl: g, userAgent: 'custom/2' }).getBooks(['x']);
  assert.equal(g.calls[0].init.headers['User-Agent'], 'custom/2');
});

test('getBooks batches at 500, POSTs token_id bodies, max 4 in flight, token absent from response is absent', async () => {
  const tokens = Array.from({ length: 1201 }, (_, i) => `t${i}`);
  let inflight = 0, peak = 0;
  const f = fakeFetch(async (url, init) => {
    inflight++; peak = Math.max(peak, inflight);
    await new Promise((r) => setTimeout(r, 5));
    inflight--;
    const body = JSON.parse(init.body);
    assert.ok(body.length <= 500);
    assert.deepEqual(Object.keys(body[0]), ['token_id']);
    return res(body.filter((b) => b.token_id !== 't7').map((b) => ({ asset_id: b.token_id, asks: [{ price: '0.9', size: '1' }, { price: '0.5', size: '2' }] })));
  });
  const m = await createPoller({ fetchImpl: f }).getBooks(tokens);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].url, 'https://clob.polymarket.com/books');
  assert.equal(f.calls[0].init.headers['Content-Type'], 'application/json');
  assert.ok(peak <= 4);
  assert.equal(m.size, 1200);
  assert.equal(m.has('t7'), false);
  assert.deepEqual(m.get('t0').asks, [{ price: '0.9', size: '1' }, { price: '0.5', size: '2' }]);
});

const okBooks = (init) => res(JSON.parse(init.body).map((b) => ({ asset_id: b.token_id, asks: [] })));
const isBatch2 = (init) => JSON.parse(init.body)[0].token_id === 't500';

for (const status of [429, 500, 503, 400]) {
  test(`getBooks rejects loudly on a persistent ${status} (no partial map; 429/5xx retried once, 4xx not)`, async () => {
    const tokens = Array.from({ length: 600 }, (_, i) => `t${i}`);
    const f = fakeFetch((url, init) => (isBatch2(init) ? res({}, status) : okBooks(init)));
    await assert.rejects(createPoller({ fetchImpl: f, booksRetryDelayMs: 0 }).getBooks(tokens), (e) => e instanceof Error && /\/books/.test(e.message) && e.message.includes(String(status)));
    assert.equal(f.calls.filter((c) => isBatch2(c.init)).length, status === 400 ? 1 : 2);
  });
}

test('getBooks: one transient 5xx on a batch is retried once and the map is complete', async () => {
  const tokens = Array.from({ length: 600 }, (_, i) => `t${i}`);
  let failed = false;
  const f = fakeFetch((url, init) => {
    if (isBatch2(init) && !failed) { failed = true; return res({}, 502); }
    return okBooks(init);
  });
  const m = await createPoller({ fetchImpl: f, booksRetryDelayMs: 0 }).getBooks(tokens);
  assert.equal(m.size, 600);
  assert.equal(f.calls.length, 3);
});

test('listUniverse rejects on 429, 5xx, network error and malformed JSON, naming the endpoint', async () => {
  for (const status of [429, 502]) {
    const f = fakeFetch(() => res({}, status));
    await assert.rejects(createPoller({ fetchImpl: f }).listUniverse(), (e) => /events\/keyset/.test(e.message) && e.message.includes(String(status)));
  }
  const net = fakeFetch(() => { throw new TypeError('fetch failed'); });
  await assert.rejects(createPoller({ fetchImpl: net }).listUniverse(), /events\/keyset/);
  const bad = fakeFetch(() => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }));
  await assert.rejects(createPoller({ fetchImpl: bad }).listUniverse(), /events\/keyset/);
  const netB = fakeFetch(() => { throw new TypeError('fetch failed'); });
  await assert.rejects(createPoller({ fetchImpl: netB }).getBooks(['a']), /\/books/);
  const notArr = fakeFetch(() => res({ nope: 1 }));
  await assert.rejects(createPoller({ fetchImpl: notArr }).getBooks(['a']), /\/books/);
});

test('getBooks([]) makes no requests', async () => {
  const f = fakeFetch(() => res([]));
  const m = await createPoller({ fetchImpl: f }).getBooks([]);
  assert.equal(m.size, 0);
  assert.equal(f.calls.length, 0);
});

test('feeFnOf is known only after listUniverse loaded the market', async () => {
  const f = fakeFetch(() => res({ events: [ev('1', [
    mk('a', ['t1', 't2'], { feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } }),
    mk('b', ['t3'], { feesEnabled: false }),
  ])] }));
  const p = createPoller({ fetchImpl: f });
  assert.equal(p.feeFnOf('t1'), null);
  await p.listUniverse();
  assert.ok(Math.abs(p.feeFnOf('t1')(0.5) - 0.0125) < 1e-12);
  assert.ok(Math.abs(p.feeFnOf('t2')(0.5) - 0.0125) < 1e-12);
  assert.equal(p.feeFnOf('t3')(0.5), 0);
  assert.equal(p.feeFnOf('nope'), null);
});

test('feeFnFromSchedule', () => {
  const fn = feeFnFromSchedule({ feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } });
  assert.ok(Math.abs(fn(0.3) - 0.05 * 0.3 * 0.7) < 1e-12);
  assert.equal(feeFnFromSchedule({ feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 2, takerOnly: true } }), null);
  assert.equal(feeFnFromSchedule({ feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: false } }), null);
  assert.equal(feeFnFromSchedule({ feesEnabled: true }), null);
  assert.equal(feeFnFromSchedule(null), null);
  assert.equal(feeFnFromSchedule(undefined), null);
  const zero = feeFnFromSchedule({ feesEnabled: false });
  for (const p of [0, 0.01, 0.5, 0.99, 1]) assert.equal(zero(p), 0);
  assert.equal(feeFnFromSchedule({ feesEnabled: false, feeSchedule: { rate: 0.05, exponent: 2, takerOnly: true } })(0.5), 0);
  assert.equal(feeFnFromSchedule({}), null);
});

test('listUniverse rejects when gamma repeats a next_cursor, naming endpoint and cursor', async () => {
  const f = fakeFetch(() => res({ events: [], next_cursor: 'LOOP' }));
  await assert.rejects(createPoller({ fetchImpl: f }).listUniverse(), (e) => /events\/keyset/.test(e.message) && e.message.includes('LOOP'));
  assert.equal(f.calls.length, 2);
});

test('listUniverse carries event tag labels and calibration quote fields', async () => {
  const f = fakeFetch(() => res({ events: [{ ...ev('t', [mk('a', ['t1', 't2'], { volumeNum: 12345, bestAsk: 0.42, bestBid: 0.4 })]), tags: [{ label: 'Sports', slug: 'sports' }, { label: 'NBA' }] }] }));
  const [e] = await createPoller({ fetchImpl: f }).listUniverse();
  assert.deepEqual(e.tags, ['Sports', 'NBA']);
  assert.equal(e.markets[0].volumeNum, 12345);
  assert.equal(e.markets[0].bestAsk, 0.42);
  assert.equal(e.markets[0].bestBid, 0.4);
});

const closedEv = (id, closedTime, markets) => ({ id, closedTime, tags: [{ label: 'Politics' }], markets });
const cm = (id, extra = {}) => ({ id, question: `q${id}`, outcomes: '["Yes", "No"]', outcomePrices: '["1", "0"]', closedTime: '2025-01-01 00:00:00+00', endDate: '2025-01-01T00:00:00Z', volumeNum: 20000, clobTokenIds: '["a","b"]', closed: true, description: 'long', ...extra });

test('walkResolvedMarkets: window mode passes closed=true and both bounds, follows the cursor', async () => {
  const f = fakeFetch((url) => (url.includes('after_cursor')
    ? res({ events: [closedEv('2', '2025-01-02T00:00:00Z', [cm('m2')])] })
    : res({ events: [closedEv('1', '2025-01-01T00:00:00Z', [cm('m1')])], next_cursor: 'C1' })));
  const seen = [];
  const r = await createPoller({ fetchImpl: f }).walkResolvedMarkets({ source: 'closedEvents', endDateMin: '2025-01-01T00:00:00Z', endDateMax: '2025-02-01T00:00:00Z', onEvent: (e) => seen.push(e) });
  assert.match(f.calls[0].url, /closed=true/);
  assert.match(f.calls[0].url, /end_date_min=2025-01-01/);
  assert.match(f.calls[0].url, /end_date_max=2025-02-01/);
  assert.deepEqual(seen.map((e) => e.id), ['1', '2']);
  assert.deepEqual(seen[0].tags, ['Politics']);
  assert.equal(seen[0].markets[0].description, undefined);
  assert.deepEqual(r, { events: 2, markets: 2, pages: 2, shrunkPages: 0 });
});

test('walkResolvedMarkets: closedSince mode orders newest-closed first and stops at the watermark', async () => {
  const f = fakeFetch(() => res({ events: [closedEv('new', '2026-11-30T00:00:00Z', [cm('m1')]), closedEv('old', '2026-11-01T00:00:00Z', [cm('m2')])], next_cursor: 'C' }));
  const seen = [];
  await createPoller({ fetchImpl: f }).walkResolvedMarkets({ source: 'closedEvents', closedSince: '2026-11-15T00:00:00Z', onEvent: (e) => seen.push(e.id) });
  assert.match(f.calls[0].url, /order=closedTime/);
  assert.match(f.calls[0].url, /ascending=false/);
  assert.deepEqual(seen, ['new']);
  assert.equal(f.calls.length, 1);
});

test('walkResolvedMarkets: openEvents mode yields only already-closed legs', async () => {
  const f = fakeFetch(() => res({ events: [{ id: 'o', tags: [], markets: [cm('done'), cm('live', { closed: false })] }, { id: 'none', tags: [], markets: [cm('x', { closed: false })] }] }));
  const seen = [];
  await createPoller({ fetchImpl: f }).walkResolvedMarkets({ source: 'openEvents', onEvent: (e) => seen.push(e) });
  assert.match(f.calls[0].url, /closed=false/);
  assert.deepEqual(seen.map((e) => e.markets.map((m) => m.id)), [['done']]);
});

test('getPriceHistory: data-api v2 URL, daily {t,p} contract; throws on 500 / 410 / unexpected body', async () => {
  const page = (data) => ({ data, pagination: { limit: 10000, offset: 0, has_more: false, next_cursor: null } });
  const f = fakeFetch(() => res(page([{ timestamp: 86400 * 2, price: 0.6, resolution_seconds: 43200 }, { timestamp: 86400, price: 0.5, resolution_seconds: 43200 }, { timestamp: 86400 + 43200, price: 0.55, resolution_seconds: 43200 }])));
  assert.deepEqual(await createPoller({ fetchImpl: f, userAgent: 'ua/test' }).getPriceHistory('123'), [{ t: 86400, p: 0.5 }, { t: 172800, p: 0.6 }]);
  assert.equal(f.calls[0].url, 'https://data-api.polymarket.com/v2/prices-history?token_id=123&interval=max&bucket_seconds=43200');
  assert.equal(f.calls[0].init.headers['User-Agent'], 'ua/test');
  const f500 = fakeFetch(() => res({}, 500));
  await assert.rejects(createPoller({ fetchImpl: f500, retryDelayMs: 0 }).getPriceHistory('1'), /prices-history/);
  assert.equal(f500.calls.length, 3); // bounded retry on 5xx, then fail loud
  const f410 = fakeFetch(() => res({}, 410));
  await assert.rejects(createPoller({ fetchImpl: f410, retryDelayMs: 0 }).getPriceHistory('1'), /410/);
  assert.equal(f410.calls.length, 1); // 4xx is not retried
  await assert.rejects(createPoller({ fetchImpl: fakeFetch(() => res({ history: [] })) }).getPriceHistory('1'), /no data array/);
});

test('getMarketContext: list-form market then event tags; null when unknown', async () => {
  const f = fakeFetch((url) => (url.includes('/markets?') ? res([{ id: '9', events: [{ id: '77' }] }]) : res({ id: '77', tags: [{ label: 'Crypto' }] })));
  const r = await createPoller({ fetchImpl: f }).getMarketContext('9');
  assert.equal(r.eventId, '77');
  assert.deepEqual(r.tags, ['Crypto']);
  assert.match(f.calls[0].url, /\/markets\?id=9$/);
  assert.match(f.calls[1].url, /\/events\/77$/);
  assert.equal(await createPoller({ fetchImpl: fakeFetch(() => res([])) }).getMarketContext('x'), null);
});

test('walkResolvedMarkets retries a transient gamma 500 once and continues', async () => {
  let n = 0;
  const f = fakeFetch(() => (++n === 1 ? res({}, 500) : res({ events: [closedEv('1', '2025-01-01T00:00:00Z', [cm('m1')])] })));
  const seen = [];
  await createPoller({ fetchImpl: f, retryDelayMs: 0 }).walkResolvedMarkets({ source: 'closedEvents', endDateMin: '2025-01-01T00:00:00Z', onEvent: (e) => seen.push(e.id) });
  assert.deepEqual(seen, ['1']);
  assert.equal(f.calls.length, 2);
});

test('walkResolvedMarkets shrinks a page that 500s at limit=100 and continues; a 1-event 500 fails loud', async () => {
  const f = fakeFetch((url) => {
    if (!url.includes('after_cursor')) return res({ events: [closedEv('1', '2025-01-01T00:00:00Z', [cm('m1')])], next_cursor: 'BAD' });
    if (url.includes('after_cursor=BAD') && url.includes('limit=100')) return res({}, 500);
    if (url.includes('after_cursor=BAD')) return res({ events: [closedEv('2', '2025-01-02T00:00:00Z', [cm('m2')])] });
    return res({ events: [] });
  });
  const seen = [];
  const r = await createPoller({ fetchImpl: f, retryDelayMs: 0 }).walkResolvedMarkets({ source: 'closedEvents', endDateMin: '2025-01-01T00:00:00Z', onEvent: (e) => seen.push(e.id) });
  assert.deepEqual(seen, ['1', '2']);
  assert.equal(r.shrunkPages, 1);
  const g = fakeFetch((url) => (url.includes('after_cursor') ? res({}, 500) : res({ events: [], next_cursor: 'X' })));
  await assert.rejects(createPoller({ fetchImpl: g, retryDelayMs: 0 }).walkResolvedMarkets({ source: 'closedEvents', onEvent: () => {} }), /HTTP 500/);
});

test('listUniverse carries event + market slugs (display-only Polymarket links)', async () => {
  const f = fakeFetch(() => res({ events: [{ ...ev('s', [mk('a', ['t1', 't2'], { slug: 'mkt-a' }), mk('b', ['t3', 't4'])]), slug: 'evt-s' }] }));
  const [e] = await createPoller({ fetchImpl: f }).listUniverse();
  assert.equal(e.slug, 'evt-s');
  assert.equal(e.markets[0].slug, 'mkt-a');
  assert.equal(e.markets[1].slug, undefined);
});

test('trimmed multi-leg markets keep createdAt and startDate (deadline creation-order check); single-leg stays slim', async () => {
  const c = { createdAt: '2026-11-24T02:14:01.1Z', startDate: '2026-11-24T02:14:30Z' };
  const f = fakeFetch(() => res({ events: [
    ev('multi', [mk('a', ['t1', 't2'], c), mk('b', ['t3', 't4'], c)]),
    ev('single', [mk('s', ['t9'], c)]),
  ] }));
  const [multi, single] = await createPoller({ fetchImpl: f }).listUniverse();
  assert.equal(multi.markets[0].createdAt, c.createdAt);
  assert.equal(multi.markets[0].startDate, c.startDate);
  assert.equal(single.markets[0].createdAt, undefined);
  assert.equal(single.markets[0].startDate, undefined);
});

test('getClosedMarkets batches ids (120 -> 3 calls), closed=true, keyed by string id, absent ids absent', async () => {
  const ids = Array.from({ length: 120 }, (_, i) => String(1000 + i));
  const f = fakeFetch((url) => {
    const got = new URL(url).searchParams.getAll('id');
    return res(got.filter((i) => i !== '1005').map((i) => ({ id: Number(i), closed: true })));
  });
  const out = await createPoller({ fetchImpl: f }).getClosedMarkets(ids);
  assert.equal(f.calls.length, 3);
  for (const c of f.calls) {
    const u = new URL(c.url);
    assert.equal(u.searchParams.get('closed'), 'true');
    assert.ok(u.searchParams.getAll('id').length <= GAMMA_IDS_PER_CALL);
    assert.match(c.url, /gamma-api\.polymarket\.com\/markets\?/);
    assert.equal(c.init.headers['User-Agent'].length > 0, true);
  }
  assert.equal(out.size, 119);
  assert.ok(out.has('1000'));
  assert.equal(out.has('1005'), false);
});

test('getClosedMarkets: empty ids -> empty map, no calls; validation-error object body throws naming the endpoint', async () => {
  const f0 = fakeFetch(() => res([]));
  assert.equal((await createPoller({ fetchImpl: f0 }).getClosedMarkets([])).size, 0);
  assert.equal(f0.calls.length, 0);
  const f = fakeFetch(() => res({ type: 'validation error', error: 'bad' }));
  await assert.rejects(createPoller({ fetchImpl: f }).getClosedMarkets(['1']), /gamma \/markets/);
});
