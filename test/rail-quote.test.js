// test/rail-quote.test.js — the watchlist rail as a quote board (PR 5.5, VX P1-10): leading outcome name, 24 h change
// in pp with neutral arrows, a 7-day series; pure (lib/rail-quote.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { railQuote, leadLabel, railSeries, dayChange, RAIL_HISTORY_COLS } from '../lib/rail-quote.mjs';

const RECORDS = JSON.parse(readFileSync(new URL('./fixtures/gallery/market-records.json', import.meta.url), 'utf8')).records;
const days = (vals, extra = {}) =>
  vals.map((v, i) => ({ snapshot_date: `2026-12-${String(10 + i).padStart(2, '0')}`, snapshot_hour: 18, source: 'cron', ...extra, ...v }));

test('leadLabel: what each headline number is the chance or value of', () => {
  assert.equal(leadLabel('categorical', RECORDS.categorical), '0 (0 bps)');
  assert.equal(leadLabel('binary', RECORDS.binary), 'Yes');
  assert.equal(leadLabel('deadline_cdf', RECORDS['deadline-cdf']), 'by Jun 30, 2027');
  assert.equal(leadLabel('threshold_ladder', RECORDS.survival), 'median');
  assert.equal(leadLabel('directional_touch', RECORDS.touch), 'range');
});

test('binary: 24h change in pp with a neutral arrow; a 7-day series', () => {
  const rows = days([0.4, 0.41, 0.42, 0.43, 0.44, 0.45, 0.46, 0.464].map((p) => ({ kind: 'binary', probability: p })));
  const q = railQuote('binary', RECORDS.binary, rows);
  assert.equal(q.change_text, '▲ +0.4 pp');
  assert.equal(q.change_dir, 'up');
  assert.equal(q.spark.points.length, 7);
  assert.equal(q.spark.format, 'pct');
  const down = railQuote('binary', RECORDS.binary, days([0.5, 0.48].map((p) => ({ kind: 'binary', probability: p }))));
  assert.equal(down.change_text, '▼ −2.0 pp');
  const flat = railQuote('binary', RECORDS.binary, days([0.5, 0.5002].map((p) => ({ kind: 'binary', probability: p }))));
  assert.equal(flat.change_text, '±0.0 pp');
  assert.equal(flat.change_dir, 'flat');
});

test('no change when the last two points are not one day apart, or there is no history', () => {
  const gap = [
    { snapshot_date: '2026-12-10', kind: 'binary', probability: 0.4 },
    { snapshot_date: '2026-12-12', kind: 'binary', probability: 0.5 },
  ];
  assert.equal(dayChange('binary', RECORDS.binary, railSeries('binary', RECORDS.binary, gap)), null);
  const none = railQuote('binary', RECORDS.binary, []);
  assert.equal(none.change_text, null);
  assert.deepEqual(none.spark.points, []);
});

test('categorical: the series follows the current leader only (another leader’s days are left out)', () => {
  const rows = days([
    { kind: 'categorical', dominant_outcome: '1 (25 bps)', dominant_prob: 0.6 },
    { kind: 'categorical', dominant_outcome: '0 (0 bps)', dominant_prob: 0.95 },
    { kind: 'categorical', dominant_outcome: '0 (0 bps)', dominant_prob: 0.99 },
  ]);
  const q = railQuote('categorical', RECORDS.categorical, rows);
  assert.deepEqual(
    q.spark.points.map((p) => p.value),
    [0.95, 0.99],
  );
  assert.equal(q.change_text, '▲ +4.0 pp');
});

test('ladder: the median moves in its own unit, never a percentage', () => {
  const rows = days([{ implied_median: 1.2 }, { implied_median: 1.25 }], { kind: 'threshold_ladder' });
  const q = railQuote('threshold_ladder', RECORDS.survival, rows);
  assert.equal(q.change_text, '▲ +$0.05B');
  assert.equal(q.spark.format, 'unit');
  assert.equal(q.spark.unit, 'B');
});

test('collapse: two captures on one day keep one point (the US-hours one)', () => {
  const rows = [
    { snapshot_date: '2026-12-10', snapshot_hour: 2, source: 'cron', kind: 'binary', probability: 0.1 },
    { snapshot_date: '2026-12-10', snapshot_hour: 18, source: 'cron', kind: 'binary', probability: 0.2 },
    { snapshot_date: '2026-12-11', snapshot_hour: 18, source: 'cron', kind: 'binary', probability: 0.25 },
  ];
  assert.deepEqual(railSeries('binary', RECORDS.binary, rows), [
    { date: '2026-12-10', value: 0.2 },
    { date: '2026-12-11', value: 0.25 },
  ]);
});

test('the rail history read is scalar columns only (no record JSONB)', () => {
  assert.doesNotMatch(RAIL_HISTORY_COLS, /record/);
  for (const c of ['market_id', 'snapshot_date', 'probability', 'dominant_outcome', 'dominant_prob', 'implied_median'])
    assert.match(RAIL_HISTORY_COLS, new RegExp(c));
});
