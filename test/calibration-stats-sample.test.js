// test/calibration-stats-sample.test.js — Wilson/band/horizon + the no-look-ahead sampler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wilson, bandOf, horizonOfDays } from '../core/calibration/stats.js';
import { sampleMarket, eligibility, isYesNoExact, parseGammaTime } from '../core/calibration/sample.js';
import { CONFIG_V1 } from '../core/calibration/category.js';

const near = (a, b, eps = 1e-5) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);

test('wilson matches reference values and clamps the ends', () => {
  let w = wilson(0, 10); assert.equal(w.lo, 0); near(w.hi, 0.27754);
  w = wilson(412, 412); assert.equal(w.hi, 1); near(w.lo, 0.99076);
  w = wilson(97, 100); near(w.lo, 0.91548); near(w.hi, 0.98975);
  w = wilson(190, 200); near(w.lo, 0.91042); near(w.hi, 0.97262);
  assert.throws(() => wilson(0, 0));
});

test('bandOf and horizonOfDays boundaries', () => {
  const cases = [[0, 0], [0.05, 1], [0.0499, 0], [0.9, 10], [0.949, 10], [0.95, 11], [1, 11]];
  for (const [p, b] of cases) assert.equal(bandOf(p, CONFIG_V1), b, `v1 bandOf(${p})`);
  // v2 bands (default config): fine tails, lower bound inclusive, 1.0 in the last band
  const v2 = [[0, 0], [0.0099, 0], [0.01, 1], [0.03, 3], [0.047, 3], [0.05, 4], [0.075, 5], [0.0999, 5], [0.1, 6], [0.5, 10], [0.9, 14], [0.925, 15], [0.97, 17], [0.99, 19], [1, 19]];
  for (const [p, b] of v2) assert.equal(bandOf(p), b, `v2 bandOf(${p})`);
  assert.equal(bandOf(1.01), null); assert.equal(bandOf(-0.01), null); assert.equal(bandOf(NaN), null);
  const hs = [[0, 'H1'], [3.9, 'H1'], [4, 'H2'], [14.5, 'H2'], [15, 'H3'], [60.9, 'H3'], [61, null], [-0.1, null]];
  for (const [d, h] of hs) assert.equal(horizonOfDays(d), h, `horizonOfDays(${d})`);
});

const T = (iso) => Date.parse(iso) / 1000;
// one point per date at 00:00:05Z from 2025-02-01 to 2025-03-31, price rising by date index
function series(from = '2025-02-01', to = '2025-03-31') {
  const out = [];
  for (let d = Date.parse(`${from}T00:00:05Z`); d <= Date.parse(`${to}T00:00:05Z`); d += 86_400_000) {
    out.push({ t: d / 1000, p: Math.round(300 + ((d - Date.parse(`${from}T00:00:05Z`)) / 86_400_000) * 5) / 1000 }); // 0.30 + 0.005/day, stays < 1
  }
  return out;
}
const market = (over = {}) => ({
  id: '501', outcomes: '["Yes", "No"]', outcomePrices: '["1", "0"]', closedTime: '2025-03-31 18:00:51+00',
  endDate: '2025-03-31T12:00:00Z', volumeNum: 25000, clobTokenIds: '["111", "222"]', ...over,
});
const priceOn = (h, date) => h.find((p) => new Date(p.t * 1000).toISOString().startsWith(date)).p;

test('sampleMarket: three anchors, real closedTime format, train/test split', () => {
  const h = series();
  const { samples, excluded } = sampleMarket(market(), h, { category: 'sports', eventId: 'e9' });
  assert.equal(excluded, null);
  assert.deepEqual(samples.map((s) => [s.horizon, s.anchorDate]), [['H1', '2025-03-29'], ['H2', '2025-03-24'], ['H3', '2025-03-01']]);
  assert.equal(samples[0].price, priceOn(h, '2025-03-29'));
  assert.equal(samples[0].priceT, T('2025-03-29T00:00:05Z'));
  assert.equal(samples[0].outcome, 1);
  assert.equal(samples[0].split, 'train');
  assert.equal(samples[0].eventId, 'e9');
  assert.equal(samples[0].band, bandOf(samples[0].price, CONFIG_V1)); // the stored column stays the v1 index
  assert.ok(Number.isFinite(parseGammaTime('2025-03-03 18:30:50.123456+00')));
});

test('sampleMarket: no look-ahead on early close or same-day anchor; no interpolation', () => {
  let r = sampleMarket(market({ closedTime: '2025-03-20 10:00:00+00' }), series(), { category: 'x' });
  assert.deepEqual(r.samples.map((s) => s.horizon), ['H3']);
  r = sampleMarket(market({ closedTime: '2025-03-29 10:00:00+00' }), series(), { category: 'x' });
  assert.deepEqual(r.samples.map((s) => s.horizon), ['H2', 'H3']); // anchor 03-29 == closed date -> none
  const gap = series().filter((p) => !new Date(p.t * 1000).toISOString().startsWith('2025-03-24'));
  r = sampleMarket(market(), gap, { category: 'x' });
  assert.deepEqual(r.samples.map((s) => s.horizon), ['H1', 'H3']);
});

test('sampleMarket: earliest point of the anchor date wins', () => {
  const h = series();
  h.push({ t: T('2025-03-29T17:00:00Z'), p: 0.99 });
  const { samples } = sampleMarket(market(), h, { category: 'x' });
  assert.equal(samples[0].priceT, T('2025-03-29T00:00:05Z'));
});

test('eligibility reasons and the exact Yes/No predicate', () => {
  assert.equal(eligibility(market({ outcomes: '["Lakers", "Celtics"]' })), 'not_yes_no');
  assert.equal(eligibility(market({ outcomes: '["yes", "no"]' })), 'not_yes_no');
  assert.equal(eligibility(market({ outcomes: '["No", "Yes"]' })), 'not_yes_no');
  assert.equal(eligibility(market({ outcomePrices: '["0.5", "0.5"]' })), 'not_clean_outcome');
  assert.equal(eligibility(market({ closedTime: '2022-12-31 23:00:00+00' })), 'before_start');
  assert.equal(eligibility(market({ volumeNum: 9999.99 })), 'low_volume');
  assert.equal(eligibility(market({ clobTokenIds: undefined })), 'no_tokens');
  assert.equal(eligibility(market({ closedTime: null })), 'no_closed_time');
  assert.equal(eligibility(market()), null);
  assert.ok(isYesNoExact(['Yes', 'No']));
  assert.equal(sampleMarket(market({ outcomePrices: '["0", "1"]' }), series(), { category: 'x' }).samples[0].outcome, 0);
  assert.equal(sampleMarket(market(), [], { category: 'x' }).excluded, 'no_history');
});

test('split boundary and series hash', () => {
  const s1 = sampleMarket(market({ closedTime: '2025-06-30 23:59:59+00', endDate: '2025-06-30T12:00:00Z' }), series('2025-05-01', '2025-06-30'), { category: 'x' });
  const s2 = sampleMarket(market({ closedTime: '2025-07-01 00:00:00+00', endDate: '2025-06-30T12:00:00Z' }), series('2025-05-01', '2025-06-30'), { category: 'x' });
  assert.equal(s1.samples[0].split, 'train');
  assert.equal(s2.samples[0].split, 'test');
  const h = series();
  const reordered = h.map(({ t, p }) => ({ p, t }));
  assert.equal(sampleMarket(market(), reordered, { category: 'x' }).samples[0].seriesSha256, sampleMarket(market(), h, { category: 'x' }).samples[0].seriesSha256);
  const swapped = [h[1], h[0], ...h.slice(2)];
  assert.notEqual(sampleMarket(market(), swapped, { category: 'x' }).samples[0].seriesSha256, sampleMarket(market(), h, { category: 'x' }).samples[0].seriesSha256);
});
