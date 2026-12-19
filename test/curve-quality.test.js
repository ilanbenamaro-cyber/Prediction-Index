// test/curve-quality.test.js — PR 4.7 (methodology 1.21.0; DQ P2-1, P2-2, P1-10 hazard): PAVA weights = 1 / max(spread,
// 1 tick) for generic survival ladders and timing curves (pinned configs keep volume), timing-window bounds from the
// raw quotes, and the display-side per-window hazard with its bounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spreadWeight, pavaWeights, adjustSnapshot, MIN_TICK } from '../core/stats.js';
import { pavaWeighting } from '../core/snapshot.js';
import { buildTiming } from '../core/timing/curve.js';
import { windowHazards, windowBoundsText, hazardText } from '../lib/deadline-cdf-format.mjs';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('spreadWeight: 1 / max(ask − bid, 1 tick); 1 without a valid two-sided quote', () => {
  assert.equal(MIN_TICK, 0.001);
  close(spreadWeight('0.49', '0.51'), 50);
  close(spreadWeight(0.5, 0.5), 1000); // locked book: floored at one (finest) tick
  close(spreadWeight(0.4995, 0.5), 1000); // below a tick cannot happen on a real book; still floored
  assert.equal(spreadWeight(null, '0.51'), 1);
  assert.equal(spreadWeight('0.49', null), 1);
  assert.equal(spreadWeight('0.6', '0.5'), 1); // crossed: no honest spread
});

test('pavaWeights: spread weights only when asked AND a two-sided quote exists; else volume (price-only days)', () => {
  const legs = [
    { volume: 900, best_bid: 0.4, best_ask: 0.42 },
    { volume: 100, best_bid: null, best_ask: 0.5 },
  ];
  const q = (m) => ({ bid: m.best_bid, ask: m.best_ask });
  const w = pavaWeights(legs, 'spread', q);
  close(w[0], 50);
  assert.equal(w[1], 1);
  assert.deepEqual(pavaWeights(legs, 'volume', q), [900, 100]);
  const priceOnly = [
    { volume: 900, best_bid: null, best_ask: null },
    { volume: 0, best_bid: null, best_ask: null },
  ];
  assert.deepEqual(pavaWeights(priceOnly, 'spread', q), [900, 1]); // no quote anywhere → volume, as before
});

test('survival: a tight fresh quote outweighs a wide, historically busy one under spread weights', () => {
  // P(>1) = 0.40 tight (1¢) vs P(>2) = 0.50 wide (20¢) on a huge lifetime volume: a violation.
  const markets = [
    { label: '>1', threshold: 1, prob: 0.4, volume: 1_000, best_bid: 0.395, best_ask: 0.405 },
    { label: '>2', threshold: 2, prob: 0.5, volume: 9_000_000, best_bid: 0.4, best_ask: 0.6 },
  ];
  const byVolume = adjustSnapshot(markets).markets;
  const bySpread = adjustSnapshot(markets, { weighting: 'spread' }).markets;
  close(byVolume[0].adjusted_prob, (0.4 * 1_000 + 0.5 * 9_000_000) / 9_001_000);
  close(bySpread[0].adjusted_prob, (0.4 * 100 + 0.5 * 5) / 105); // weights 1/0.01 and 1/0.2
  assert.ok(bySpread[0].adjusted_prob < 0.41 && byVolume[0].adjusted_prob > 0.49);
});

test('pinned configs keep volume weights (D2); generic money ladders use spread weights', () => {
  const spacex = JSON.parse(readFileSync(new URL('../core/markets/spacex.json', import.meta.url), 'utf8'));
  assert.equal(pavaWeighting(spacex), 'volume');
  assert.equal(pavaWeighting(null), 'volume');
  assert.equal(pavaWeighting({ threshold: { parser: 'money' } }), 'spread');
  assert.equal(pavaWeighting({ threshold: {} }), 'volume'); // bucket / other configs
});

const leg = (id, day, raw, bid, ask, extra = {}) => ({
  id,
  label: id,
  deadline: { iso: `2027-0${day}-01T03:59:59.000Z`, ms: Date.parse(`2027-0${day}-01T03:59:59.000Z`) },
  raw,
  bid,
  ask,
  volume: 1000,
  midpoint_source: 'clob_midpoint',
  settled: null,
  ...extra,
});

test('timing window bounds: [bidᵢ − askᵢ₋₁, askᵢ − bidᵢ₋₁] clamped, first from 0, last [1 − ask, 1 − bid]', () => {
  const t = buildTiming([leg('a', 1, 0.12, 0.1, 0.14), leg('b', 2, 0.23, 0.2, 0.26), leg('c', 3, 0.31, 0.3, 0.32)], 0);
  const b = t.windows.map((w) => w.bounds);
  assert.deepEqual(b, [
    { low: 0.1, high: 0.14 },
    { low: 0.06, high: 0.16 },
    { low: 0.04, high: 0.12 },
    { low: 0.68, high: 0.7 },
  ]);
  t.windows.forEach((w, i) => close(w.probability, [0.12, 0.11, 0.08, 0.69][i]));
});

test('timing window bounds: clamped to [0, 1]; omitted (never filled in) when a needed quote is missing', () => {
  const clamped = buildTiming([leg('a', 1, 0.12, 0.1, 0.14), leg('b', 2, 0.13, 0.11, 0.15)], 0);
  assert.deepEqual(clamped.windows[1].bounds, { low: 0, high: 0.05 }); // 0.11 − 0.14 < 0 → 0
  const gap = buildTiming([leg('a', 1, 0.12, 0.1, 0.14), leg('b', 2, 0.23, null, null, { midpoint_source: 'last_trade' }), leg('c', 3, 0.31, 0.3, 0.32)], 0);
  assert.deepEqual(
    gap.windows.map((w) => 'bounds' in w),
    [true, false, false, true],
  );
});

test('timing window bounds: windows after a date settled No start from 0 (that cumulative is known)', () => {
  const t = buildTiming([leg('a', 1, 0, null, null, { settled: 'no' }), leg('b', 2, 0.2, 0.18, 0.22), leg('c', 3, 0.3, 0.28, 0.32)], 0);
  assert.equal(t.windows[0].from, '2027-01-01T03:59:59.000Z');
  assert.deepEqual(t.windows[0].bounds, { low: 0.18, high: 0.22 });
});

test('timing PAVA: spread weights (a tight later quote pulls an inverted pair toward itself)', () => {
  // raw later (0.30, tight) < earlier (0.40, wide): non-decreasing pool weights 1/0.30 and 1/0.01
  const t = buildTiming([leg('a', 1, 0.4, 0.25, 0.55), leg('b', 2, 0.3, 0.295, 0.305)], 0);
  const adj = t.legs.map((l) => l.adjusted_probability);
  const pooled = (0.4 * (1 / 0.3) + 0.3 * 100) / (1 / 0.3 + 100);
  close(adj[0], pooled);
  close(adj[1], pooled);
  assert.ok(pooled < 0.31);
});

test('windowHazards (display-side): h = p ÷ (1 − cumulative before), bounds from the quotes; none for the open lump', () => {
  const t = buildTiming([leg('a', 1, 0.12, 0.1, 0.14), leg('b', 2, 0.23, 0.2, 0.26), leg('c', 3, 0.31, 0.3, 0.32)], 0);
  const legs = t.legs.map((l) => ({ deadline: l.deadline.iso, bid: l.bid, ask: l.ask, settled: l.settled ?? undefined }));
  const h = windowHazards(t.windows, legs);
  close(h[0].value, 0.12);
  close(h[0].low, 0.1);
  close(h[0].high, 0.14);
  close(h[1].value, 0.11 / 0.88);
  close(h[1].low, 0.06 / 0.9);
  close(h[1].high, 0.16 / 0.86);
  close(h[2].value, 0.08 / 0.77);
  close(h[2].low, 0.04 / 0.8);
  close(h[2].high, 0.12 / 0.74);
  assert.equal(h[3], null);
  assert.equal(hazardText(h[0]), 'if not before: 12.0% (10.0%–14.0%)');
  assert.equal(windowBoundsText(t.windows[1]), 'quotes allow 6.0%–16.0%');
  assert.equal(hazardText(null), null);
  // no previous quote → value only, no invented range
  const noQ = windowHazards(
    t.windows,
    legs.map((l) => ({ deadline: l.deadline })),
  );
  assert.ok(noQ[1].value > 0 && !('low' in noQ[1]));
  assert.ok('low' in noQ[0]); // the first window's "before" is 0, known
});
