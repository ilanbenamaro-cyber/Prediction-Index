// test/calibration-signal.test.js — witness-backed calibration signals (design §4.5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { detectCalibration } from '../core/calibration/signal.js';
import { validateSignal } from '../core/calibration/validate.js';
import { canonicalJson } from '../core/edges/detect.js';
import { ratingConfigOf } from '../core/calibration/category.js';

// v1 bins (12 bands, 1¢ price-gap guard): the rating config a stored v1 bins row is read with (calibration v2 tests:
// test/calibration-v2.test.js)
const V1 = ratingConfigOf(null);

const NOW = Date.parse('2026-12-01T12:00:00Z');
const END = new Date(NOW + 7 * 86_400_000).toISOString(); // H2
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);
const liveBins = {
  'sports|10|H2': { n: 500, k: 475, rate: 0.95, lo: 0.93, hi: 0.966, meanPrice: 0.91, direction: 'over' },
  'sports|11|H2': { n: 500, k: 477, rate: 0.955, lo: 0.94, hi: 0.965, meanPrice: 0.97, direction: 'under' },
  'sports|9|H2': { n: 500, k: 465, rate: 0.93, lo: 0.915, hi: 0.945, meanPrice: 0.89, direction: 'over' },
};
const cand = (over = {}) => ({
  marketId: 'm1', eventId: 'e1', question: 'Q?', endDate: END, category: 'sports', volume: 50_000,
  outcomes: '["Yes", "No"]', yesToken: 'y1', noToken: 'n1', fee: 0, ...over,
});
const book = (levels, extra = {}) => ({ asks: levels.map(([p, s]) => ({ price: String(p), size: String(s) })).reverse(), ...extra });
const fee5 = (p) => 0.05 * p * (1 - p);
const opts = (over = {}) => ({ liveBins, binsVersion: 'v1', feeFnOf: () => fee5, feeInfoOf: () => ({ feesEnabled: true }), now: NOW, ...over });
const run = (books, c = cand(), o = opts()) => detectCalibration(c, new Map(Object.entries(books)), o, V1);

test('YES signal: exact EV and bound edge at one level; schema-valid', () => {
  const [s, ...rest] = run({ y1: book([[0.9, 100]]) });
  assert.equal(rest.length, 0);
  assert.equal(s.side, 'YES'); assert.equal(s.band, 10); assert.equal(s.horizon, 'H2');
  // PR 4.2 top-up at ask .90, rate .05: USDC fee .0045, share fee .005 → buy 100, hold 99.5. Per held share:
  // cost 90/99.5 = .904523, USDC fee .45/99.5 = .004523 → EV USDC .95 − .904523 − .004523 = .040955 (the worse),
  // EV shares .95 − .904523 = .045477; bound .93 − .909045 = .020955.
  assert.equal(s.shares, 99.5); assert.equal(s.buyShares, 100);
  near(s.evUsdcFee, 0.040955); near(s.evShareFee, 0.045477);
  near(s.evPerShare, 0.040955); near(s.edgeAtBound, 0.020955);
  assert.equal(s.feeModel, 'worst_of_two_topup');
  assert.equal(s.netPerShare, s.evPerShare);
  assert.equal(s.binsVersion, 'v1'); assert.equal(s.bin.rate, 0.95);
  assert.deepEqual(s.feeInfo, { feesEnabled: true });
  assert.equal(s.booksSha256, createHash('sha256').update(canonicalJson(s.booksUsed)).digest('hex'));
  assert.deepEqual(validateSignal(s), { ok: true });
  const bad = { ...s }; delete bad.evPerShare;
  assert.equal(validateSignal(bad).ok, false);
});

test('YES ask at the bound: no signal', () => {
  // a bin mean at the ask, so only the bound decides
  const atMean = { ...liveBins, 'sports|10|H2': { ...liveBins['sports|10|H2'], meanPrice: 0.93 } };
  assert.equal(run({ y1: book([[0.93, 100]]) }, cand(), opts({ liveBins: atMean })).length, 0);
});

test('size walk: per-level fees, stops when the bound fails', () => {
  const [s] = run({ y1: book([[0.9, 100], [0.92, 50], [0.94, 10]]) });
  // top-up: .92 still passes (.93 − (.92 + .00368)/.996 = .00261); held 99.5 + 49.8 = 149.3 for 150 bought;
  // cost 136/149.3 = .910918, USDC fee .634/149.3 = .004246 → EV USDC .034836, EV shares .039082
  assert.equal(s.shares, 149.3); assert.equal(s.buyShares, 150);
  near(s.perShareCost, 0.910918); near(s.perShareFee, 0.004246);
  near(s.evUsdcFee, 0.034836); near(s.evShareFee, 0.039082); near(s.evPerShare, 0.034836);
});

test('size walk stops at the band edge (Review Focus 7)', () => {
  const [s] = run({ y1: book([[0.895, 100], [0.905, 100]]) });
  assert.equal(s.band, 9); assert.equal(s.buyShares, 100); assert.equal(s.shares, 99.475); // held: 100·(1 − .05·.105)
});

test('unknown fee -> no signal (Review Focus 1)', () => {
  assert.equal(run({ y1: book([[0.9, 100]]) }, cand(), opts({ feeFnOf: () => null })).length, 0);
});

test('NO side rated from 1 − askNO (Review Focus 2)', () => {
  const out = run({ y1: book([[0.5, 100]]), n1: book([[0.03, 100]]) });
  assert.equal(out.length, 1);
  const [s] = out;
  assert.equal(s.side, 'NO'); near(s.impliedYes, 0.97); assert.equal(s.band, 11); assert.equal(s.binKey, 'sports|11|H2');
  // top-up: USDC fee .05·.03·.97 = .001455, share fee .05·.97 = .0485 → hold 95.15 of 100 bought; per held share cost
  // 3/95.15 = .031529, USDC fee .1455/95.15 = .001529 → EV .045 − .031529 − .001529 = .011942; bound .035 − .033058 = .001942
  near(s.evPerShare, 0.011942); near(s.edgeAtBound, 0.001942); near(s.evShareFee, 0.013471);
});

test('eligibility: no live bin, C5 24 h, C6 volume, named outcomes, witness', () => {
  assert.equal(run({ y1: book([[0.6, 100]]) }).length, 0); // band 6: no live bin
  const h1 = { ...liveBins, 'sports|10|H1': liveBins['sports|10|H2'] };
  const at = (h) => cand({ endDate: new Date(NOW + h * 3_600_000).toISOString() });
  assert.equal(run({ y1: book([[0.9, 100]]) }, at(23), opts({ liveBins: h1 })).length, 0);
  assert.equal(run({ y1: book([[0.9, 100]]) }, at(25), opts({ liveBins: h1 })).length, 1);
  assert.equal(run({ y1: book([[0.9, 100]]) }, cand({ volume: 9999 })).length, 0);
  assert.equal(run({ y1: book([[0.9, 100]]) }, cand({ outcomes: '["Lakers", "Celtics"]' })).length, 0);
  assert.equal(run({ y1: { asks: [] } }).length, 0);
  assert.equal(run({}).length, 0);
});

test('below min order -> untradable row, reason set', () => {
  const [s] = run({ y1: book([[0.9, 3]], { min_order_size: '5' }) });
  assert.equal(s.tradable, false); assert.equal(s.reason, 'below_min_order'); assert.equal(s.minOrderShares, 5);
  assert.deepEqual(validateSignal(s), { ok: true });
});

test('band comes from the book, not the candidate quote', () => {
  const [s] = run({ y1: book([[0.9, 100]]) }, cand({ gammaAsk: 0.88 }));
  assert.equal(s.band, 10);
});

test('NO ask 0.80 is rated in band 3 (float 1 − 0.8 rounding), and a deeper level never crosses bands', () => {
  const bin = { n: 500, k: 50, rate: 0.1, lo: 0.08, hi: 0.15, meanPrice: 0.205, direction: 'under' };
  const c = cand({ category: 'politics' });
  const o = opts({ liveBins: { 'politics|3|H2': bin, 'politics|2|H2': bin }, feeFnOf: () => () => 0 });
  const [s] = run({ n1: book([[0.8, 10]]) }, c, o);
  assert.equal(s.band, 3); assert.equal(s.shares, 10);
  // best NO ask .79 (implied .21, band 3), then .80 (implied .20 — band 3 only with rounding), then .81 (band 2: stop)
  const [t] = run({ n1: book([[0.79, 10], [0.8, 10], [0.81, 10]]) }, c, o);
  assert.equal(t.band, 3); assert.equal(t.shares, 20);
});

test('direction guard (owner decision 2026-12-07, open question 1 (a)): YES only in over bins, NO only in under bins', () => {
  // YES at .90 passes the bound test in band 10 (lo .93) but the bin is flipped to 'under' -> no YES signal
  const flipped = { ...liveBins, 'sports|10|H2': { ...liveBins['sports|10|H2'], direction: 'under' } };
  assert.equal(run({ y1: book([[0.9, 100]]) }, cand(), opts({ liveBins: flipped })).length, 0);
  // NO at .03 (implied .97, band 11) passes the bound test but the bin is flipped to 'over' -> no NO signal
  const flippedNo = { ...liveBins, 'sports|11|H2': { ...liveBins['sports|11|H2'], direction: 'over' } };
  assert.equal(run({ y1: book([[0.5, 100]]), n1: book([[0.03, 100]]) }, cand(), opts({ liveBins: flippedNo })).length, 0);
  // a live bin with no direction never signals either side
  const none = { 'sports|10|H2': { ...liveBins['sports|10|H2'], direction: null } };
  assert.equal(run({ y1: book([[0.9, 100]]) }, cand(), opts({ liveBins: none })).length, 0);
  // agreeing sides still signal (the existing fixtures: YES in over band 10, NO in under band 11)
  assert.equal(run({ y1: book([[0.9, 100]]) })[0].side, 'YES');
  assert.equal(run({ y1: book([[0.5, 100]]), n1: book([[0.03, 100]]) })[0].side, 'NO');
});
