import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTiming } from '../core/timing/curve.js';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const DAY = 86_400_000;
const leg = (i, raw, extra = {}) => {
  const ms = Date.parse('2027-01-01T00:00:00Z') + i * 90 * DAY;
  return {
    id: `L${i}`, label: `leg ${i}`, deadline: { iso: new Date(ms).toISOString(), ms },
    raw, bid: null, ask: null, volume: null, midpoint_source: 'midpoint', settled: null, ...extra,
  };
};
const ladder = (raws, extra = () => ({})) => raws.map((r, i) => leg(i, r, extra(i)));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const probs = (t) => t.windows.map((w) => w.probability);

test('windows are adjusted increments and sum to 1; median is the first window with F >= 0.5', () => {
  const t = buildTiming(ladder([0.08, 0.21, 0.38, 0.55]), NOW);
  const want = [0.08, 0.13, 0.17, 0.17, 0.45];
  assert.equal(t.windows.length, 5);
  probs(t).forEach((p, i) => near(p, want[i]));
  near(probs(t).reduce((a, b) => a + b, 0), 1);
  assert.deepEqual(t.median, { window_index: 3 });
  assert.equal(t.windows[0].from, null);
  assert.equal(t.windows[1].from, t.legs[0].deadline.iso);
  assert.equal(t.windows[1].to, t.legs[1].deadline.iso);
  assert.equal(t.windows[4].to, null);
  assert.equal(t.windows[4].from, t.legs[3].deadline.iso);
  assert.equal('order_breaks' in t, false);
  assert.equal('band' in t, false);
  assert.equal('happened' in t, false);
});

test('F never reaches 0.5 -> beyond_last', () => {
  const t = buildTiming(ladder([0.1, 0.2, 0.3]), NOW);
  assert.deepEqual(t.median, { beyond_last: true });
});

test('inversion pools in the NON-DECREASING (time) direction and is reported past 0.005', () => {
  const t = buildTiming(ladder([0.30, 0.25]), NOW);
  near(t.legs[0].adjusted_probability, 0.275);
  near(t.legs[1].adjusted_probability, 0.275);
  assert.equal(t.order_breaks.length, 1);
  near(t.order_breaks[0].gap, 0.05);
  assert.equal(t.order_breaks[0].earlier, 'L0');
  assert.equal(t.order_breaks[0].later, 'L1');
  // pooled direction: a fine-ordered ladder is untouched
  const ok = buildTiming(ladder([0.25, 0.30]), NOW);
  near(ok.legs[0].adjusted_probability, 0.25);
  near(ok.legs[1].adjusted_probability, 0.30);
});

test('spread weights the pool (1.21.0): 1 / max(spread, 1 tick), volume ignored', () => {
  // spreads 0.10 and 0.02 → weights 10 and 50; the busier leg (volume 300) no longer dominates
  const t = buildTiming(ladder([0.30, 0.20], (i) => ({ volume: i === 0 ? 300 : 100, bid: i === 0 ? 0.25 : 0.19, ask: i === 0 ? 0.35 : 0.21 })), NOW);
  near(t.legs[0].adjusted_probability, (0.30 * 10 + 0.20 * 50) / 60);
});

test('small inversion (0.3 pp) is pooled but not an order break', () => {
  const t = buildTiming(ladder([0.303, 0.30]), NOW);
  assert.equal('order_breaks' in t, false);
});

test('band: ask curve gives the earlier window, bid curve the later', () => {
  const raws = [0.2, 0.4, 0.6];
  const t = buildTiming(ladder(raws, (i) => ({ bid: raws[i] - 0.15, ask: raws[i] + 0.15 })), NOW);
  assert.deepEqual(t.median, { window_index: 2 });
  assert.deepEqual(t.band, { low_index: 1, high_index: 3 }); // ask [.35,.55,.75] -> 1; bid [.05,.25,.45] never reaches .5 -> 3 (beyond_last)
});

test('band uses window count for beyond_last', () => {
  const t = buildTiming(ladder([0.1, 0.2], (i) => ({ bid: 0.05, ask: 0.6 })), NOW);
  assert.deepEqual(t.band, { low_index: 0, high_index: 2 });
});

test('a leg missing a bid or ask -> no band key', () => {
  const t = buildTiming(ladder([0.2, 0.4, 0.6], (i) => ({ bid: 0.1, ask: i === 1 ? null : 0.7 })), NOW);
  assert.equal('band' in t, false);
});

test('middle leg unpriced: skipped, window spans prev -> next date', () => {
  const t = buildTiming(ladder([0.1, null, 0.4]), NOW);
  assert.equal(t.windows.length, 3);
  assert.equal(t.windows[1].from, t.legs[0].deadline.iso);
  assert.equal(t.windows[1].to, t.legs[2].deadline.iso);
  near(t.windows[1].probability, 0.3);
  assert.equal('adjusted_probability' in t.legs[1], false);
  assert.equal(t.legs.length, 3);
});

test('fewer than 2 priced legs -> raw legs, no windows, no median', () => {
  const t = buildTiming(ladder([null, 0.4, null]), NOW);
  assert.equal(t.legs.length, 3);
  assert.equal('windows' in t, false);
  assert.equal('median' in t, false);
  assert.equal('band' in t, false);
});

test("settled 'yes' -> happened by earliest such leg, no windows", () => {
  const t = buildTiming(ladder([0.2, 1, 1], (i) => (i > 0 ? { settled: 'yes' } : {})), NOW);
  assert.deepEqual(t.happened, { by: t.legs[1].deadline.iso });
  assert.equal('windows' in t, false);
  assert.equal('median' in t, false);
});

test("settled 'no' legs are raw-0 points; first window starts at the latest one", () => {
  const t = buildTiming([leg(0, null, { settled: 'no' }), leg(1, null, { settled: 'no' }), leg(2, 0.2), leg(3, 0.6)], NOW);
  assert.equal(t.windows[0].from, t.legs[1].deadline.iso);
  assert.equal(t.windows[0].to, t.legs[2].deadline.iso);
  near(probs(t).reduce((a, b) => a + b, 0), 1);
  assert.equal(t.legs[0].adjusted_probability, 0);
});

test('legs are returned sorted by deadline', () => {
  const t = buildTiming([leg(2, 0.5), leg(0, 0.1), leg(1, 0.3)], NOW);
  assert.deepEqual(t.legs.map((l) => l.id), ['L0', 'L1', 'L2']);
});

test("two settled 'no' legs and no live priced leg -> legs only", () => {
  const t = buildTiming([leg(0, null, { settled: 'no' }), leg(1, null, { settled: 'no' }), leg(2, null)], NOW);
  assert.equal(t.legs.length, 3);
  for (const k of ['windows', 'median', 'band', 'happened']) assert.equal(k in t, false);
});

test('F5: a gap of exactly 0.5 pp is not a break even when float puts it a hair above (0.115 - 0.11); 0.6 pp is', () => {
  assert.ok(0.115 - 0.11 > 0.005); // 0.0050000000000000044: the float edge this guards
  assert.equal('order_breaks' in buildTiming(ladder([0.115, 0.11]), NOW), false);
  assert.equal('order_breaks' in buildTiming(ladder([0.105, 0.1]), NOW), false);
  const t = buildTiming(ladder([0.106, 0.1]), NOW);
  assert.equal(t.order_breaks.length, 1);
  near(t.order_breaks[0].gap, 0.006);
});
