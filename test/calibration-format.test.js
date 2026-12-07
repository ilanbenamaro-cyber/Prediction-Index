// test/calibration-format.test.js — calibration screener/panel view models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCalRow, buildCalRows, calHeader, panelModel, parseCalParams, LABEL } from '../lib/calibration-format.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const sig = (id, extra = {}) => ({
  id, marketId: `m${id}`, eventId: 'e1', question: `Q${id}`, side: 'YES', ask: 0.9, category: 'sports', binKey: 'sports|10|H2',
  bin: { n: 400, k: 380, rate: 0.95, lo: 0.924, hi: 0.967, direction: 'over' }, evPerShare: 0.04, edgeAtBound: 0.02,
  shares: 100, perShareCost: 0.9, daysToEnd: 7, tradable: true, reason: null, computedAt: new Date(NOW - 30_000).toISOString(), ...extra,
});

test('header text is exact and carries the label', () => {
  assert.equal(calHeader({ binsVersion: 'ab12', marketCount: 104212, splitDate: '2025-07-01T00:00:00Z' }),
    'CALIBRATION · statistical, not guaranteed · bins vab12 · 104,212 resolved markets · split 2025-07-01');
  assert.equal(LABEL, 'statistical, not guaranteed');
  assert.equal(calHeader({ binsVersion: null, marketCount: NaN, splitDate: null }), 'CALIBRATION · statistical, not guaranteed · no bins yet');
});

test('rows sorted by EV desc; tradable first; same-event rows counted', () => {
  const { rows, events } = buildCalRows([
    { signal: sig('a', { evPerShare: 0.02 }) }, { signal: sig('b', { evPerShare: 0.05 }) },
    { signal: sig('c', { evPerShare: 0.09, tradable: false, reason: 'below_min_order' }) },
  ], { includeUntradable: true }, NOW);
  assert.deepEqual(rows.map((r) => r.id), ['b', 'a', 'c']);
  assert.equal(events.get('e1'), 3);
});

test('below_min_order hidden unless includeUntradable; 4-minute-old signal is stale and not tradable', () => {
  const db = [{ signal: sig('a') }, { signal: sig('c', { tradable: false, reason: 'below_min_order' }) }];
  assert.deepEqual(buildCalRows(db, {}, NOW).rows.map((r) => r.id), ['a']);
  const old = toCalRow(sig('s', { computedAt: new Date(NOW - 4 * 60_000).toISOString() }), NOW);
  assert.equal(old.stale, true); assert.equal(old.tradable, false);
});

test('NO row shows the mirrored rate and interval', () => {
  const r = toCalRow(sig('n', { side: 'NO', ask: 0.03 }), NOW);
  assert.ok(Math.abs(r.rate - 0.05) < 1e-12);
  assert.ok(Math.abs(r.lo - 0.033) < 1e-12 && Math.abs(r.hi - 0.076) < 1e-12);
});

test('panel: collecting/unconfirmed show status and n only; live places the ask', () => {
  assert.deepEqual(panelModel({ bin: { status: 'collecting', n: 120 }, side: 'YES', ask: 0.5 }),
    { status: 'collecting', n: 120, rate: null, lo: null, hi: null, ask: 0.5, label: LABEL });
  assert.equal(panelModel({ bin: { status: 'unconfirmed', n: 900, rate: 0.5 }, side: 'YES', ask: 0.5 }).rate, null);
  const live = panelModel({ bin: { status: 'live', n: 400, rate: 0.95, lo: 0.924, hi: 0.967, direction: 'over' }, side: 'YES', ask: 0.9 });
  assert.equal(live.position, 'below_interval');
  assert.equal(panelModel({ bin: null, side: 'YES', ask: null }).status, 'no_bin');
});

test('parseCalParams is strict', () => {
  assert.deepEqual(parseCalParams({ category: 'sports', side: 'NO', min: '1.5', size: 'x', days: ' ', all: '1', junk: 'y', small: '1' }),
    { category: 'sports', side: 'NO', minEvCents: 1.5, includeUntradable: true });
  assert.deepEqual(parseCalParams({ category: 'nope', side: 'yes' }), { minEvUsd: 1 });
});

test('calibration dust: expected dollars below $1 hidden by default; sort by expected dollars; links', () => {
  const big = sig('big', { evPerShare: 0.02, shares: 500 }); // $10
  const tiny = sig('tiny', { evPerShare: 0.09, shares: 5 }); // $0.45
  const { rows } = buildCalRows([{ signal: tiny }, { signal: big }], parseCalParams({}), NOW);
  assert.deepEqual(rows.map((r) => r.id), ['big']);
  const all = buildCalRows([{ signal: tiny }, { signal: big }], parseCalParams({ small: '1' }), NOW).rows;
  assert.deepEqual(all.map((r) => r.id), ['big', 'tiny']);
  assert.equal(toCalRow(sig('l', { eventSlug: 'nba-x', slug: 'lal' }), NOW).polymarketUrl, 'https://polymarket.com/event/nba-x/lal');
  assert.equal(toCalRow(sig('l'), NOW).polymarketUrl, null);
});
