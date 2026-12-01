import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPoller } from '../lib/ingest/poller.mjs';
import { feeFnFromSchedule } from '../lib/ingest/fees.mjs';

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

test('listUniverse filters single-open-leg events, closed/non-accepting legs; trims fields; parses tokens', async () => {
  const f = fakeFetch(() => res({ events: [
    ev('single', [mk('a', ['t1'])]),
    ev('oneclosed', [mk('a', ['t1']), mk('b', ['t2'], { closed: true })]),
    ev('notaccepting', [mk('a', ['t1']), mk('b', ['t2'], { acceptingOrders: false })]),
    ev('notokens', [mk('a', ['t1']), { ...mk('b', []), clobTokenIds: undefined }]),
    ev('ok', [mk('a', ['t1', 't2'], { feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } }), mk('b', ['t3', 't4']), mk('c', ['t5'], { closed: true })]),
  ] }));
  const out = await createPoller({ fetchImpl: f }).listUniverse();
  assert.equal(out.length, 1);
  const e = out[0];
  assert.equal(e.id, 'ok');
  assert.equal(e.negRisk, true);
  assert.equal(e.title, undefined);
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
  assert.equal(f.calls[0].init.headers['User-Agent'], 'prediction-index/1.0 (edge-screener)');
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

for (const status of [429, 500, 503, 400]) {
  test(`getBooks rejects loudly on ${status} (no partial map)`, async () => {
    const tokens = Array.from({ length: 600 }, (_, i) => `t${i}`);
    const f = fakeFetch((url, init, n) => (n === 2 ? res({}, status) : res(JSON.parse(init.body).map((b) => ({ asset_id: b.token_id, asks: [] })))));
    await assert.rejects(createPoller({ fetchImpl: f }).getBooks(tokens), (e) => e instanceof Error && /\/books/.test(e.message) && e.message.includes(String(status)));
  });
}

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
