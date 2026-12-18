// test/scan-run.test.js — scan runner (lib/scan-run.mjs), fake deps, no network, no env.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runScan } from '../lib/scan-run.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const leg = (n, key, endDate, fee = 0) => ({ marketId: `m${n}`, question: `Q${n}`, key, yesToken: `y${n}`, noToken: `n${n}`, endDate, fee });
// threshold 'above' (deadline edges are never tradable): YES on leg 1 + NO on leg 2
const structure = { family: 'threshold', direction: 'above', eventId: 'e1', legs: [leg(1, 1, '2027-03-31T00:00:00Z'), leg(2, 2, '2027-06-30T00:00:00Z')] };
const fee0 = { feesEnabled: false };
const feeSchedules = [fee0];
const book = (p, size = 100) => ({ asks: [{ price: String(p), size: String(size) }] });
const goodBooks = () => new Map([['y1', book(0.42)], ['n2', book(0.45)]]);
const fresh = (ageMs = 60_000) => ({ structures: [structure], feeSchedules, refreshedAt: new Date(NOW - ageMs).toISOString() });

function mk({ universe = fresh(), books = goodBooks, prev = new Map(), booksImpl, writeImpl, validate, detect } = {}) {
  const calls = { getBooks: [], write: [], logs: [] };
  const deps = {
    ingest: { getBooks: booksImpl ?? (async (t) => { calls.getBooks.push(t); return books(); }) },
    store: {
      readUniverse: async () => universe,
      readCurrent: async () => prev,
      writeScan: writeImpl ?? (async (x) => { calls.write.push(x); }),
    },
    log: (...a) => calls.logs.push(a),
  };
  if (validate) deps.validateEdge = validate;
  if (detect) deps.detectEdges = detect;
  return { deps, calls };
}
const opts = (o = {}) => ({ budgetMs: 50_000, now: NOW, ...o });

test('complete scan writes once with the right diff and logs tokens + ms', async () => {
  const { deps, calls } = mk();
  const r = await runScan(deps, opts());
  assert.equal(r.status, 'complete');
  assert.equal(r.structures, 1);
  assert.equal(r.tokens, 4);
  assert.deepEqual(calls.getBooks[0].sort(), ['n1', 'n2', 'y1', 'y2']);
  assert.equal(r.edges, 1);
  assert.equal(r.tradable, 1);
  assert.equal(r.opened, 1);
  assert.equal(r.closed, 0);
  assert.equal(calls.write.length, 1);
  assert.equal(calls.write[0].diff.opened.length, 1);
  assert.equal(calls.write[0].next.size, 1);
  assert.ok(calls.logs.some((l) => /tokens/.test(JSON.stringify(l)) && /ms/.test(JSON.stringify(l))));
});

test('edge present in prev but gone now (store without 0028: grace off) -> closed event carries logged edge', async () => {
  const seed = mk();
  await runScan(seed.deps, opts());
  const edge = [...seed.calls.write[0].next.values()][0];
  const prev = new Map([[edge.id, { edge, logged: edge }]]);
  prev.graceColumns = false;
  const { deps, calls } = mk({ prev, books: () => new Map([['y1', book(0.6)], ['n2', book(0.55)]]) });
  const r = await runScan(deps, opts());
  assert.equal(r.status, 'complete');
  assert.equal(r.closed, 1);
  assert.equal(calls.write[0].diff.closed[0].id, edge.id);
});

test('missing universe -> aborted universe_stale, nothing written', async () => {
  const { deps, calls } = mk({ universe: null });
  const r = await runScan(deps, opts());
  assert.equal(r.status, 'aborted');
  assert.equal(r.reason, 'universe_stale');
  assert.equal(calls.write.length, 0);
  assert.equal(calls.getBooks.length, 0);
});

test('universe older than 45 min -> universe_stale; exactly 45 min is still fresh (strict >)', async () => {
  const stale = mk({ universe: fresh(46 * 60_000) });
  const r = await runScan(stale.deps, opts());
  assert.equal(r.reason, 'universe_stale');
  assert.equal(stale.calls.write.length, 0);
  const ok = mk({ universe: fresh(45 * 60_000) });
  assert.equal((await runScan(ok.deps, opts())).status, 'complete');
});

test('getBooks rejection -> aborted, writeScan not called', async () => {
  const { deps, calls } = mk({ booksImpl: async () => { throw new Error('clob 503'); } });
  const r = await runScan(deps, opts());
  assert.equal(r.status, 'aborted');
  assert.match(r.reason, /clob 503/);
  assert.equal(calls.write.length, 0);
});

test('budget overrun -> aborted budget_exceeded, nothing written', async () => {
  const { deps, calls } = mk();
  let t = 0;
  const r = await runScan(deps, opts({ budgetMs: 100, clock: () => (t += 60) }));
  assert.equal(r.status, 'aborted');
  assert.equal(r.reason, 'budget_exceeded');
  assert.equal(calls.write.length, 0);
});

test('invalid edge is dropped and logged loudly; valid ones still written', async () => {
  const { deps, calls } = mk({ validate: () => ({ ok: false, errors: ['/net bad'] }) });
  const r = await runScan(deps, opts());
  assert.equal(r.status, 'complete');
  assert.equal(r.edges, 0);
  assert.equal(calls.write[0].next.size, 0);
  assert.ok(calls.logs.some((l) => /invalid/i.test(JSON.stringify(l))));
});

test('fees come from leg.fee -> feeSchedules (fee null -> fee_unknown, untradable)', async () => {
  const a = mk();
  assert.equal((await runScan(a.deps, opts())).tradable, 1);
  // leg 2 (its n2 token is used) has no fee info
  const noFee = { ...structure, legs: [structure.legs[0], { ...structure.legs[1], fee: null }] };
  const b = mk({ universe: { ...fresh(), structures: [noFee] } });
  const r = await runScan(b.deps, opts());
  assert.equal(r.edges, 1);
  assert.equal(r.tradable, 0);
  // an out-of-range index is treated as unknown, not a crash
  const bad = { ...structure, legs: [structure.legs[0], { ...structure.legs[1], fee: 9 }] };
  const c = mk({ universe: { ...fresh(), structures: [bad] } });
  assert.equal((await runScan(c.deps, opts())).tradable, 0);
});

test('summary reports universeCacheHit', async () => {
  const hit = mk({ universe: { ...fresh(), cacheHit: true } });
  assert.equal((await runScan(hit.deps, opts())).universeCacheHit, true);
  const miss = mk();
  assert.equal((await runScan(miss.deps, opts())).universeCacheHit, false);
});

test('writeScan failure -> aborted with reason (not thrown)', async () => {
  const { deps } = mk({ writeImpl: async () => { throw new Error('db down'); } });
  const r = await runScan(deps, opts());
  assert.equal(r.status, 'aborted');
  assert.match(r.reason, /db down/);
});

test('refreshedAt in the future -> universe_stale, nothing written', async () => {
  const { deps, calls } = mk({ universe: fresh(-60_000) });
  const r = await runScan(deps, opts());
  assert.equal(r.status, 'aborted');
  assert.equal(r.reason, 'universe_stale');
  assert.equal(calls.write.length, 0);
});

test('missingBooks counts requested tokens absent from the response', async () => {
  const { deps, calls } = mk(); // goodBooks returns only n1 + y2 of 4 requested
  const r = await runScan(deps, opts());
  assert.equal(r.missingBooks, 2);
  assert.ok(calls.logs.some((l) => /missingBooks.{1,3}2/.test(String(l[1]))));
});

test('budget exhausted by readUniverse -> aborted budget_exceeded before getBooks, nothing written', async () => {
  const { deps, calls } = mk();
  let t = 0;
  const r = await runScan(deps, opts({ budgetMs: 100, clock: () => { const v = t; t += 150; return v; } }));
  assert.equal(r.status, 'aborted');
  assert.equal(r.reason, 'budget_exceeded');
  assert.equal(calls.getBooks.length, 0);
  assert.equal(calls.write.length, 0);
});
