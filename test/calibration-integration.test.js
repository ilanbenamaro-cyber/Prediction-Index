// test/calibration-integration.test.js — candidates, universe `cal`, and the isolated calibration step of the scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCandidates } from '../core/calibration/candidates.js';
import { runUniverseRefresh } from '../lib/universe-run.mjs';
import { encodeUniverse, decodeUniverse, decodeShardedUniverse, decodeCal } from '../lib/universe-codec.mjs';
import { runScan, diffCalibration } from '../lib/scan-run.mjs';
import { ratingConfigOf } from '../core/calibration/category.js';

const V1 = ratingConfigOf(null); // these bins are v1 (12 bands); v2 rating: test/calibration-v2.test.js

const NOW = Date.parse('2026-12-01T12:00:00Z');
const END = new Date(NOW + 7 * 86_400_000).toISOString(); // H2
const fee5 = (p) => 0.05 * p * (1 - p);
const LIVE = {
  'sports|10|H2': { n: 500, k: 475, rate: 0.95, lo: 0.93, hi: 0.966, meanPrice: 0.91, direction: 'over' },
  'sports|11|H2': { n: 500, k: 477, rate: 0.955, lo: 0.94, hi: 0.965, meanPrice: 0.97, direction: 'under' },
};
const mkt = (id, extra = {}) => ({
  id, question: `Q${id}`, endDate: END, outcomes: '["Yes", "No"]', volumeNum: 50_000, clobTokenIds: [`y${id}`, `n${id}`],
  bestAsk: 0.9, bestBid: 0.89, feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true }, ...extra,
});
const evt = (id, markets, tags = ['Sports']) => ({ id, tags, markets });
const opts = { now: NOW, feeFnOfMarket: (m) => (m.feeSchedule ? fee5 : null), feeIndexOf: (m) => (m.feeSchedule ? 0 : null) };

test('findCandidates: eligibility (C5, C6, Yes/No, fee) and the gamma prefilter on both sides', () => {
  const r = findCandidates([evt('e', [
    mkt('ok'),
    mkt('soon', { endDate: new Date(NOW + 23 * 3_600_000).toISOString() }),
    mkt('thin', { volumeNum: 9_999 }),
    mkt('named', { outcomes: '["Lakers", "Celtics"]' }),
    mkt('nofee', { feeSchedule: undefined }),
    mkt('noedge', { bestAsk: 0.95, bestBid: 0.5 }),
    mkt('noonly', { bestAsk: 0.5, bestBid: 0.97 }), // NO ask .03 -> implied YES .97, band 11
  ])], LIVE, opts, V1);
  assert.deepEqual(r.candidates.map((c) => c.marketId).sort(), ['noonly', 'ok']);
  assert.equal(r.candidates[0].category, 'sports');
  assert.equal(r.candidates.find((c) => c.marketId === 'ok').fee, 0);
});

test('findCandidates: margin boundary, missing bestBid skips only NO, tag precedence, cap', () => {
  // YES score (PR 4.2, top-up) = lo − (ask + fee(ask)) / (1 − fee(ask)/ask) vs −0.01
  // a bin whose mean sits at these asks, so only the margin decides (the price-gap guard has its own test)
  const near = { ...LIVE, 'sports|10|H2': { ...LIVE['sports|10|H2'], meanPrice: 0.94 } };
  const at = (ask) => findCandidates([evt('e', [mkt('m', { bestAsk: ask, bestBid: undefined })])], near, opts, V1).candidates.length;
  assert.equal(at(0.933), 1); // .93 − (.933 + .0031256)/.99665 = −.009272 > −.01
  assert.equal(at(0.935), 0); // .93 − (.935 + .0030388)/.99675 = −.011097 (was −.0080 under the USDC-only rule)
  assert.equal(at(0.945), 0); // −.0176
  const p = findCandidates([evt('e', [mkt('m')], ['Politics', 'Sports'])], LIVE, opts, V1);
  assert.equal(p.candidates[0].category, 'sports');
  const many = Array.from({ length: 5 }, (_, i) => mkt(`c${i}`, { bestAsk: 0.9 + i * 0.001, bestBid: undefined })); // all band 10
  const capped = findCandidates([evt('e', many)], LIVE, opts, { ...V1, maxCandidates: 2 });
  assert.equal(capped.candidates.length, 2);
  assert.equal(capped.dropped, 3);
  assert.deepEqual(capped.candidates.map((c) => c.marketId), ['c0', 'c1']); // largest prefilter edges kept
  // missing bestBid skips only the NO side: a NO-only market without a bid is not a candidate
  assert.equal(findCandidates([evt('e', [mkt('n', { bestAsk: 0.5, bestBid: undefined })])], LIVE, opts, V1).candidates.length, 0);
});

test('findCandidates: direction guard — YES scored only in over bins, NO only in under bins', () => {
  const flip = (d10, d11) => ({ 'sports|10|H2': { ...LIVE['sports|10|H2'], direction: d10 }, 'sports|11|H2': { ...LIVE['sports|11|H2'], direction: d11 } });
  const ids = (live) => findCandidates([evt('e', [mkt('ok'), mkt('noonly', { bestAsk: 0.5, bestBid: 0.97 })])], live, opts, V1).candidates.map((c) => c.marketId).sort();
  assert.deepEqual(ids(LIVE), ['noonly', 'ok']);
  assert.deepEqual(ids(flip('under', 'under')), ['noonly']); // YES in an under bin: not scored
  assert.deepEqual(ids(flip('over', 'over')), ['ok']); // NO in an over bin: not scored
  assert.deepEqual(ids(flip(null, null)), []);
});

// ── universe ──
const structEvent = { id: 'board', negRisk: true, tags: [], markets: [
  { id: 'a', question: 'Will A win?', description: 'd', resolutionSource: 's', active: true, closed: false, acceptingOrders: true, endDate: END, outcomes: '["Yes","No"]', clobTokenIds: ['ya', 'na'], feesEnabled: false },
  { id: 'b', question: 'Will B win?', description: 'd', resolutionSource: 's', active: true, closed: false, acceptingOrders: true, endDate: END, outcomes: '["Yes","No"]', clobTokenIds: ['yb', 'nb'], feesEnabled: false },
] };
const binsRec = { version: 'bv1', builtAt: new Date(NOW - 3_600_000).toISOString(), bins: new Map([['sports|10|H2', { key: 'sports|10|H2', status: 'live', ...LIVE['sports|10|H2'] }], ['sports|3|H2', { key: 'sports|3|H2', status: 'collecting' }]]) };
function uDeps({ readLatestBins } = {}) {
  const calls = { write: [], logs: [] };
  const store = { writeUniverse: async (x) => { calls.write.push(x); return {}; } };
  if (readLatestBins) store.readLatestBins = readLatestBins;
  return { calls, deps: { ingest: { listUniverse: async () => [structEvent, evt('single', [mkt('s1')])] }, store, log: (...a) => calls.logs.push(a) } };
}

test('universe: candidates + every live bin stored as cal; phase-1 structures unchanged', async () => {
  const { deps, calls } = uDeps({ readLatestBins: async () => binsRec });
  const r = await runUniverseRefresh(deps, { budgetMs: 10_000, clock: () => NOW, calReserveMs: 0 });
  assert.equal(r.status, 'complete'); assert.equal(r.calibration, 'complete'); assert.equal(r.calCandidates, 1);
  const dec = decodeUniverse(calls.write[0]);
  assert.equal(dec.structures.length, 1);
  assert.equal(dec.cal.binsVersion, 'bv1');
  assert.deepEqual(Object.keys(dec.cal.liveBins), ['sports|10|H2']);
  assert.equal(dec.cal.candidates[0].marketId, 's1');
  assert.equal(dec.feeSchedules[dec.cal.candidates[0].fee].feeSchedule.rate, 0.05);
});

test('universe: no bins -> no cal, still complete; bins read throwing -> aborted calibration, universe written', async () => {
  let { deps, calls } = uDeps({ readLatestBins: async () => null });
  let r = await runUniverseRefresh(deps, { budgetMs: 10_000, clock: () => NOW, calReserveMs: 0 });
  assert.equal(r.status, 'complete'); assert.equal(r.calibration, 'no_bins');
  assert.equal(decodeUniverse(calls.write[0]).cal, undefined);
  ({ deps, calls } = uDeps({ readLatestBins: async () => { throw new Error('relation "calibration_bins" does not exist'); } }));
  r = await runUniverseRefresh(deps, { budgetMs: 10_000, clock: () => NOW, calReserveMs: 0 });
  assert.equal(r.status, 'complete'); assert.equal(r.calibration, 'aborted'); assert.match(r.calReason, /does not exist/);
  assert.equal(calls.write.length, 1);
  ({ deps } = uDeps());
  assert.equal((await runUniverseRefresh(deps, { budgetMs: 10_000, clock: () => NOW, calReserveMs: 0 })).calibration, 'off');
});

test('codec: without cal the version equals the phase-1 encoding; cal round-trips', () => {
  const base = { structures: [{ family: 'exclusive', eventId: 'e', legs: [] }], feeSchedules: [], events: 2 };
  assert.equal(encodeUniverse({ ...base, cal: null }).version, encodeUniverse(base).version);
  const cal = { binsVersion: 'v', liveBins: {}, candidates: [] };
  assert.deepEqual(decodeUniverse(encodeUniverse({ ...base, cal })).cal, cal);
});

// ── scan ──
const cand = { marketId: 's1', eventId: 'single', question: 'Qs1', endDate: END, category: 'sports', volume: 50_000, outcomes: '["Yes", "No"]', yesToken: 'ys1', noToken: 'ns1', fee: 0 };
const leg = (n) => ({ marketId: `m${n}`, question: `Q${n}`, key: n, yesToken: `y${n}`, noToken: `n${n}`, endDate: '2027-06-30T00:00:00Z', fee: 1 });
const universe = (cal = { binsVersion: 'bv1', liveBins: LIVE, candidates: [cand] }) => ({
  structures: [{ family: 'threshold', direction: 'above', eventId: 'e1', legs: [leg(1), leg(2)] }],
  feeSchedules: [{ feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } }, { feesEnabled: false }],
  refreshedAt: new Date(NOW - 60_000).toISOString(), ...(cal ? { cal } : {}),
});
const book = (p, size = 100) => ({ asks: [{ price: String(p), size: String(size) }] });
function sDeps({ u = universe(), prevCal = new Map(), detectCalibration, calBooks } = {}) {
  const calls = { getBooks: [], write: [], calWrite: [], logs: [] };
  const deps = {
    ingest: { getBooks: async (t) => { calls.getBooks.push(t); if (calls.getBooks.length === 1) return new Map([['y1', book(0.42)], ['n2', book(0.45)]]); if (calBooks) return calBooks(); return new Map([['ys1', book(0.9)]]); } },
    store: {
      readUniverse: async () => u, readCurrent: async () => new Map(), writeScan: async (x) => { calls.write.push(x); },
      readCalCurrent: async () => prevCal, writeCalScan: async (x) => { calls.calWrite.push(x); },
    },
    log: (...a) => calls.logs.push(a),
  };
  if (detectCalibration) deps.detectCalibration = detectCalibration;
  return { deps, calls };
}

test('scan: edge getBooks gets exactly the structure tokens; candidates in a second call; signal written', async () => {
  const { deps, calls } = sDeps();
  const r = await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => NOW });
  assert.equal(r.status, 'complete'); assert.equal(r.calibration, 'complete');
  assert.deepEqual(calls.getBooks[0].sort(), ['n1', 'n2', 'y1', 'y2']);
  assert.deepEqual(calls.getBooks[1].sort(), ['ns1', 'ys1']);
  assert.equal(calls.write.length, 1);
  assert.equal(r.calSignals, 1); assert.equal(r.calOpened, 1);
  const [sig] = calls.calWrite[0].next.values();
  assert.equal(sig.side, 'YES'); assert.equal(sig.binsVersion, 'bv1'); assert.equal(sig.feeInfo.feeSchedule.rate, 0.05);
});

test('scan: calibration throwing or its getBooks rejecting -> edges still written, calibration aborted', async () => {
  let { deps, calls } = sDeps({ detectCalibration: () => { throw new Error('boom'); } });
  let r = await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => NOW });
  assert.equal(r.status, 'complete'); assert.equal(r.calibration, 'aborted'); assert.equal(r.calReason, 'boom');
  assert.equal(calls.write.length, 1); assert.equal(calls.calWrite.length, 0);
  ({ deps, calls } = sDeps({ calBooks: () => { throw new Error('clob /books failed with HTTP 500'); } }));
  r = await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => NOW });
  assert.equal(r.calibration, 'aborted'); assert.equal(calls.write.length, 1);
});

test('scan: no cal -> no_bins; budget nearly spent -> skipped_budget, no calibration write; deps absent -> off', async () => {
  let { deps, calls } = sDeps({ u: universe(null) });
  assert.equal((await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => NOW })).calibration, 'no_bins');
  let t = NOW;
  ({ deps, calls } = sDeps());
  deps.store.writeScan = async () => { t += 40_000; };
  const r = await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => t });
  assert.equal(r.calibration, 'skipped_budget'); assert.equal(calls.calWrite.length, 0);
  ({ deps } = sDeps());
  delete deps.store.readCalCurrent;
  assert.equal((await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => NOW })).calibration, 'off');
});

test('diffCalibration: bin gone -> closed bin_not_live; bins version change -> resized', () => {
  const s = (id, binsVersion, extra = {}) => ({ id, binKey: 'sports|10|H2', binsVersion, shares: 10, netPerShare: 0.05, ...extra });
  const prev = new Map([['a', { edge: s('a', 'v1'), logged: s('a', 'v1') }], ['b', { edge: s('b', 'v1'), logged: s('b', 'v1') }], ['c', { edge: s('c', 'v1', { binKey: 'sports|2|H2' }), logged: s('c', 'v1', { binKey: 'sports|2|H2' }) }]]);
  const next = new Map([['a', s('a', 'v2')]]);
  prev.graceColumns = false; // close on the first miss (pre-0028); the grace path is test/scan-close-grace.test.js
  const { diff, closeReasons } = diffCalibration(prev, next, LIVE);
  assert.deepEqual(diff.resized.map((x) => x.id), ['a']);
  assert.equal(closeReasons.get('b'), 'no_longer_qualifies');
  assert.equal(closeReasons.get('c'), 'bin_not_live');
});

test('universe: a hanging bins read times out (calibration aborted) and the universe is still written; low budget skips it', async () => {
  let { deps, calls } = uDeps({ readLatestBins: () => new Promise(() => {}) });
  let r = await runUniverseRefresh(deps, { budgetMs: 10_000, clock: () => NOW, calTimeoutMs: 20, calReserveMs: 0 });
  assert.equal(r.status, 'complete'); assert.equal(r.calibration, 'aborted'); assert.match(r.calReason, /timed out/);
  assert.equal(calls.write.length, 1);
  ({ deps, calls } = uDeps({ readLatestBins: async () => binsRec }));
  r = await runUniverseRefresh(deps, { budgetMs: 10_000, clock: () => NOW, calReserveMs: 20_000 });
  assert.equal(r.calibration, 'skipped_budget'); assert.equal(calls.write.length, 1);
});

// ── sharded layout (plan 2.3): live market data changes only the cal payload, never the universe version ──
test('universe (sharded store): live market data moves -> same universe version, new cal version; the fee index still resolves', async () => {
  const runWith = async (volumeNum) => {
    const writes = [];
    const deps = {
      ingest: { listUniverse: async () => [structEvent, evt('single', [mkt('s1', { volumeNum })])] },
      store: { readLatestBins: async () => binsRec, writeUniverseSplit: async (x, meta) => { writes.push({ x, meta }); return { layout: 'sharded', piecesWritten: 65 }; } },
      log: () => {},
    };
    const r = await runUniverseRefresh(deps, { budgetMs: 10_000, clock: () => NOW, calReserveMs: 0 });
    return { r, w: writes[0] };
  };
  const a = await runWith(50_000), b = await runWith(60_000); // the candidate carries volume; structures do not
  assert.equal(a.r.status, 'complete');
  assert.equal(a.r.layout, 'sharded');
  assert.equal(a.r.piecesWritten, 65);
  assert.equal(a.w.meta.events, 2);
  assert.equal(a.w.x.sharded.version, b.w.x.sharded.version, 'universe version ignores live market data');
  assert.equal(a.r.version, a.w.x.sharded.version);
  assert.notEqual(a.w.x.cal.version, b.w.x.cal.version, 'cal version moves with it');
  const enc = a.w.x.sharded;
  const s = decodeShardedUniverse({ version: enc.version, sha256: enc.sha256, manifest: enc.manifest },
    new Map(enc.pieces.map((p) => [p.version, p.chunks.map((data, idx) => ({ idx, data }))])));
  assert.equal(s.structures.length, 1);
  const c = decodeCal(a.w.x.cal);
  assert.equal(c.cal.candidates[0].marketId, 's1');
  assert.equal(s.feeSchedules[c.cal.candidates[0].fee].feeSchedule.rate, 0.05);
  // the combined fallback the store uses without 0030 still carries everything
  assert.deepEqual(decodeUniverse(a.w.x.combined()).cal, c.cal);
});
