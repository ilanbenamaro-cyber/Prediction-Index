// test/universe-run.test.js — universe refresh runner (lib/universe-run.mjs), fake deps, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runUniverseRefresh } from '../lib/universe-run.mjs';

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
      store: { writeUniverse: writeImpl ?? (async (x) => { calls.write.push(x); }) },
      log: (...a) => calls.logs.push(a),
    },
  };
}

test('complete walk writes once, only structured events, with fees for every token', async () => {
  const { deps: d, calls } = deps({ events: [goodEvent('e1'), lonelyEvent, goodEvent('e2')] });
  const r = await runUniverseRefresh(d, { budgetMs: 10_000 });
  assert.equal(r.status, 'complete');
  assert.equal(r.structures, 2);
  assert.equal(r.events, 3);
  assert.equal(calls.write.length, 1);
  const w = calls.write[0];
  assert.equal(w.structures.length, 2);
  assert.equal(w.events, 3);
  assert.deepEqual(Object.keys(w.fees).sort(), ['ye1a', 'ne1a', 'ye1b', 'ne1b', 'ye2a', 'ne2a', 'ye2b', 'ne2b'].sort());
  assert.deepEqual(w.fees.ye1a, { feesEnabled: true, feeSchedule: { rate: 0.04, exponent: 1, takerOnly: true } });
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

test('numeric clob token ids still get fees (string comparison)', async () => {
  const ev = { id: 'num', negRisk: true, markets: [mkt('p', { clobTokenIds: [111, 222] }), mkt('q', { clobTokenIds: [333, 444] })] };
  const { deps: d, calls } = deps({ events: [ev] });
  const r = await runUniverseRefresh(d, { budgetMs: 10_000 });
  assert.equal(r.status, 'complete');
  assert.deepEqual(Object.keys(calls.write[0].fees).sort(), ['111', '222', '333', '444']);
});
