// test/universe-run.test.js — universe refresh runner (lib/universe-run.mjs), fake deps, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runUniverseRefresh } from '../lib/universe-run.mjs';
import { decodeUniverse } from '../lib/universe-codec.mjs';

const mkt = (n, extra = {}) => ({
  id: `m${n}`, question: `Will X happen by deadline ${n}?`, groupItemTitle: `g${n}`, description: 'd', resolutionSource: 'src',
  active: true, closed: false, acceptingOrders: true, endDate: '2027-03-31T00:00:00Z', outcomes: '["Yes","No"]',
  clobTokenIds: [`y${n}`, `n${n}`], feesEnabled: true, feeSchedule: { rate: 0.04, exponent: 1, takerOnly: true }, ...extra,
});
// negRisk exclusive board with 2 real rows -> structured
const goodEvent = (id) => ({ id, negRisk: true, markets: [mkt(`${id}a`), mkt(`${id}b`)] });
const lonelyEvent = { id: 'lone', negRisk: false, markets: [mkt('z1'), mkt('z2')] }; // not structured (no family fits)

function deps({ events, listImpl, writeImpl } = {}) {
  const calls = { list: 0, write: [], logs: [] };
  return {
    calls,
    deps: {
      ingest: { listUniverse: listImpl ?? (async () => { calls.list++; return events; }) },
      store: { writeUniverse: writeImpl ?? (async (x, meta) => { calls.write.push({ ...x, meta }); return {}; }) },
      log: (...a) => calls.logs.push(a),
    },
  };
}

test('complete walk writes once, encoded; legs carry fee index into deduped feeSchedules', async () => {
  const { deps: d, calls } = deps({ events: [goodEvent('e1'), lonelyEvent, goodEvent('e2')] });
  const r = await runUniverseRefresh(d, { budgetMs: 10_000 });
  assert.equal(r.status, 'complete');
  assert.equal(r.structures, 2);
  assert.equal(r.events, 3);
  assert.ok(r.bytes > 0 && r.gzBytes > 0 && r.chunks >= 1);
  assert.equal(calls.write.length, 1);
  const w = calls.write[0];
  assert.equal(w.meta.events, 3);
  const dec = decodeUniverse({ chunks: w.chunks, sha256: w.sha256 });
  assert.equal(dec.structures.length, 2);
  assert.equal(dec.events, 3);
  // 4 markets share one schedule -> exactly one entry, every leg points at it
  assert.deepEqual(dec.feeSchedules, [{ feesEnabled: true, feeSchedule: { rate: 0.04, exponent: 1, takerOnly: true } }]);
  for (const s of dec.structures) for (const l of s.legs) assert.equal(l.fee, 0);
  assert.equal(dec.structures[0].legs[0].yesToken, 'ye1a');
});

test('distinct schedules get distinct indexes; market without fee info -> fee null', async () => {
  const other = { rate: 0.1, exponent: 1, takerOnly: true };
  const ev = { id: 'f', negRisk: true, markets: [mkt('a'), mkt('b', { feeSchedule: other }), mkt('c', { feesEnabled: undefined, feeSchedule: undefined })] };
  const { deps: d, calls } = deps({ events: [ev] });
  assert.equal((await runUniverseRefresh(d, { budgetMs: 10_000 })).status, 'complete');
  const dec = decodeUniverse({ chunks: calls.write[0].chunks, sha256: calls.write[0].sha256 });
  assert.equal(dec.feeSchedules.length, 2);
  const byTok = Object.fromEntries(dec.structures[0].legs.map((l) => [l.yesToken, l.fee]));
  assert.deepEqual(byTok, { ya: 0, yb: 1, yc: null });
});

test('listUniverse rejection -> aborted, nothing written', async () => {
  const { deps: d, calls } = deps({ listImpl: async () => { throw new Error('gamma down'); } });
  const r = await runUniverseRefresh(d, { budgetMs: 10_000 });
  assert.equal(r.status, 'aborted');
  assert.match(r.reason, /gamma down/);
  assert.equal(calls.write.length, 0);
});

test('budget overrun -> aborted, nothing written', async () => {
  const { deps: d, calls } = deps({ events: [goodEvent('e1')] });
  let t = 0;
  const r = await runUniverseRefresh(d, { budgetMs: 100, clock: () => (t += 60) });
  assert.equal(r.status, 'aborted');
  assert.equal(r.reason, 'budget_exceeded');
  assert.equal(calls.write.length, 0);
});

test('writeUniverse failure -> aborted with reason, not thrown', async () => {
  const { deps: d } = deps({ events: [goodEvent('e1')], writeImpl: async () => { throw new Error('db down'); } });
  const r = await runUniverseRefresh(d, { budgetMs: 10_000 });
  assert.equal(r.status, 'aborted');
  assert.match(r.reason, /db down/);
});

test('empty structured set is refused (never overwrite universe with nothing)', async () => {
  const { deps: d, calls } = deps({ events: [lonelyEvent] });
  const r = await runUniverseRefresh(d, { budgetMs: 10_000 });
  assert.equal(r.status, 'aborted');
  assert.equal(r.reason, 'no_structures');
  assert.equal(calls.write.length, 0);
});

test('numeric clob token ids still map to their leg fee (string comparison)', async () => {
  const ev = { id: 'num', negRisk: true, markets: [mkt('p', { clobTokenIds: [111, 222] }), mkt('q', { clobTokenIds: [333, 444] })] };
  const { deps: d, calls } = deps({ events: [ev] });
  const r = await runUniverseRefresh(d, { budgetMs: 10_000 });
  assert.equal(r.status, 'complete');
  const dec = decodeUniverse({ chunks: calls.write[0].chunks, sha256: calls.write[0].sha256 });
  assert.equal(dec.structures[0].legs.length, 2);
  for (const l of dec.structures[0].legs) assert.equal(l.fee, 0);
});

test('cleanupError from the store is logged but the run is still complete', async () => {
  const { deps: d, calls } = deps({ events: [goodEvent('e1')], writeImpl: async () => ({ cleanupError: 'del down' }) });
  const r = await runUniverseRefresh(d, { budgetMs: 10_000 });
  assert.equal(r.status, 'complete');
  assert.ok(calls.logs.some((l) => /del down/.test(JSON.stringify(l))));
});
