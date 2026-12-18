// test/deadline-cdf-page.test.js — Task 7: the deadline_cdf market-page helpers.
// Pure display copy (lib/deadline-cdf-format.mjs), the per-leg movement read from history rows
// (R12: adjusted probabilities only, matched by deadline; "collecting" below the horizon, D16), and the
// lean history projection for this kind (only legs' label/deadline/adjusted_probability survive).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtDay, windowLabel, medianText, bandText, notComparableText, orderBreakItems, isProbKind } from '../lib/deadline-cdf-format.mjs';
import { deriveLegMovement, leanHistoryRow, leanSelect } from '../lib/market-history.mjs';

const W = [
  { from: null, to: '2027-01-31', probability: 0.08 },
  { from: '2027-01-31', to: '2027-03-31', probability: 0.13 },
  { from: '2027-03-31', to: '2027-06-30', probability: 0.17 },
  { from: '2027-06-30', to: '2027-12-31', probability: 0.17 },
  { from: '2027-12-31', to: null, probability: 0.45 },
];

test('fmtDay: YYYY-MM-DD → "Mon D, YYYY" with no timezone drift; junk passes through', () => {
  assert.equal(fmtDay('2027-01-31'), 'Jan 31, 2027');
  assert.equal(fmtDay('2027-12-31'), 'Dec 31, 2027');
  assert.equal(fmtDay('2027-03-01T03:59:00Z'), 'Mar 1, 2027');
  assert.equal(fmtDay(null), '—');
  assert.equal(fmtDay('soon'), 'soon');
});

test('windowLabel: now–first date, between dates, and "after <last> or never"', () => {
  assert.equal(windowLabel(W[0]), 'now – Jan 31, 2027');
  assert.equal(windowLabel(W[2]), 'Mar 31, 2027 – Jun 30, 2027');
  assert.equal(windowLabel(W[4]), 'after Dec 31, 2027 or never');
});

test('medianText: window index → between/before; beyond_last → after last or never', () => {
  assert.equal(medianText({ window_index: 3 }, W), 'between Jun 30, 2027 and Dec 31, 2027');
  assert.equal(medianText({ window_index: 0 }, W), 'before Jan 31, 2027');
  assert.equal(medianText({ beyond_last: true }, W), 'after Dec 31, 2027 or never');
  assert.equal(medianText(undefined, W), null);
  assert.equal(medianText({ window_index: 9 }, W), null); // out of range → nothing, never a guess
});

test('bandText: start of the low window to the end of the high window, shown as given', () => {
  assert.equal(bandText({ low_index: 2, high_index: 4 }, W), 'Mar 31, 2027 – after Dec 31, 2027 or never');
  assert.equal(bandText({ low_index: 0, high_index: 1 }, W), 'now – Mar 31, 2027');
  assert.equal(bandText({ low_index: 3, high_index: 3 }, W), 'Jun 30, 2027 – Dec 31, 2027');
  // a band that does not bracket the median (last-trade outside bid/ask) is NOT adjusted
  assert.equal(bandText({ low_index: 4, high_index: 1 }, W), 'after Dec 31, 2027 – Mar 31, 2027');
  // both ends past the last date: one window, said once (not "after X – after X or never")
  assert.equal(bandText({ low_index: 4, high_index: 4 }, W), 'after Dec 31, 2027 or never');
  assert.equal(bandText({ low_index: 0, high_index: 0 }, W), 'now – Jan 31, 2027');
  assert.equal(bandText(undefined, W), null);
  assert.equal(bandText({ low_index: 0, high_index: 7 }, W), null);
});

test('notComparableText: one plain sentence per reason; unknown reason falls back honestly', () => {
  assert.match(notComparableText('created_apart'), /more than 10 minutes apart/);
  assert.match(notComparableText('end_date_mismatch'), /end date disagrees/);
  assert.match(notComparableText('unparsed'), /not readable/);
  assert.equal(notComparableText('weird'), 'not comparable (weird)');
});

test('orderBreakItems: labels from legs, gap in pp, edge = the pair edge, else any event edge, else null', () => {
  const legs = [{ id: 'a', label: 'March 31' }, { id: 'b', label: 'June 30' }, { id: 'c', label: 'Dec 31' }];
  const breaks = [{ earlier: 'a', later: 'b', gap: 0.021 }, { earlier: 'b', later: 'c', gap: 0.01 }];
  const pairEdge = { id: 'e1', legIds: ['b', 'a'] };
  const otherEdge = { id: 'e2', legIds: ['a', 'c'] };
  assert.deepEqual(orderBreakItems(breaks, legs, [otherEdge, pairEdge]), [
    { earlier: 'March 31', later: 'June 30', gapPp: 2.1, edgeId: 'e1' },
    { earlier: 'June 30', later: 'Dec 31', gapPp: 1, edgeId: 'e2' },
  ]);
  assert.deepEqual(orderBreakItems(breaks, legs, []).map((b) => b.edgeId), [null, null]);
  // an unknown leg id is shown as its id, never dropped
  assert.equal(orderBreakItems([{ earlier: 'zz', later: 'a', gap: 0.006 }], legs, [])[0].earlier, 'zz');
  assert.deepEqual(orderBreakItems(undefined, legs, []), []);
});

test('isProbKind: deadline_cdf formats as a probability like binary/categorical', () => {
  assert.equal(isProbKind('deadline_cdf'), true);
  assert.equal(isProbKind('categorical'), true);
  assert.equal(isProbKind('binary'), true);
  assert.equal(isProbKind('survival'), false);
});

// ── movement (R12) ──
const DAY = 86_400_000;
const dateAt = (i) => new Date(Date.UTC(2026, 10, 1) + i * DAY).toISOString().slice(0, 10);
const cdfRow = (i, legs, extra = {}) => ({
  snapshot_date: dateAt(i), snapshot_hour: 18, source: 'cron', kind: 'deadline_cdf',
  record: { snapshot: { derived: { legs } } }, ...extra,
});
const L = (deadline, adj, raw = 0.9) => ({ label: deadline, deadline, raw_probability: raw, ...(adj != null ? { adjusted_probability: adj } : {}) });

test('deriveLegMovement: 7d/30d change in ADJUSTED probability per leg, matched by deadline', () => {
  const rows = [];
  for (let i = 0; i <= 30; i++) rows.push(cdfRow(i, [L('2027-03-31', 0.10 + i * 0.001), L('2027-06-30', 0.30 + i * 0.002)]));
  const m = deriveLegMovement(rows);
  assert.equal(m.d7.status, 'ok');
  assert.equal(m.d30.status, 'ok');
  assert.ok(Math.abs(m.d7.by_deadline['2027-03-31'] - 0.007) < 1e-9);
  assert.ok(Math.abs(m.d30.by_deadline['2027-06-30'] - 0.06) < 1e-9);
});

test('deriveLegMovement: never from raw prices; a leg missing then or now → null (no fabricated 0)', () => {
  const rows = [];
  for (let i = 0; i <= 7; i++) {
    // the June leg has a raw price every day but no adjusted probability on day 0; Sept is new today
    const legs = [L('2027-03-31', 0.2), L('2027-06-30', i === 0 ? null : 0.4, 0.1 + i)];
    if (i === 7) legs.push(L('2027-09-30', 0.5));
    rows.push(cdfRow(i, legs));
  }
  const m = deriveLegMovement(rows);
  assert.equal(m.d7.status, 'ok');
  assert.equal(m.d7.by_deadline['2027-03-31'], 0);
  assert.equal(m.d7.by_deadline['2027-06-30'], null);
  assert.equal(m.d7.by_deadline['2027-09-30'], null);
});

test('deriveLegMovement: fewer days than the horizon → collecting (D16), per horizon', () => {
  const rows = [];
  for (let i = 0; i <= 10; i++) rows.push(cdfRow(i, [L('2027-03-31', 0.2)]));
  const m = deriveLegMovement(rows);
  assert.equal(m.d7.status, 'ok');
  assert.deepEqual(m.d30, { status: 'collecting', days_have: 10, days_needed: 30 });
  assert.deepEqual(deriveLegMovement([]).d7, { status: 'collecting', days_have: 0, days_needed: 7 });
});

test('deriveLegMovement: earlier categorical (nested_deadline) rows and resolution rows never count', () => {
  const rows = [];
  for (let i = 0; i < 20; i++) rows.push({ snapshot_date: dateAt(i), snapshot_hour: 18, source: 'cron', kind: 'categorical', record: { snapshot: { derived: {} } } });
  for (let i = 20; i <= 25; i++) rows.push(cdfRow(i, [L('2027-03-31', 0.2)]));
  rows.push(cdfRow(26, [L('2027-03-31', 1)], { source: 'transition' }));
  const m = deriveLegMovement(rows);
  assert.deepEqual(m.d7, { status: 'collecting', days_have: 5, days_needed: 7 });
});

test('deriveLegMovement: a gap around the horizon day does not stretch "7d" into a longer window', () => {
  // rows on day 0 and day 10 only: day 3 (= 10 − 7) has no row within 2 days → nulls, not a 10-day change
  const m = deriveLegMovement([cdfRow(0, [L('2027-03-31', 0.1)]), cdfRow(10, [L('2027-03-31', 0.3)])]);
  assert.equal(m.d7.status, 'ok');
  assert.equal(m.d7.by_deadline['2027-03-31'], null);
});

// ── lean projection ──
test('leanSelect(deadline_cdf) projects only the legs path, never the full record', () => {
  const sel = leanSelect('deadline_cdf');
  assert.match(sel, /legs:record->snapshot->derived->legs/);
  assert.doesNotMatch(sel, /(^|,\s*)record(\s*,|$)/);
  assert.doesNotMatch(sel, /raw_inputs|outcomes|markets/);
});

test('leanHistoryRow keeps only label/deadline/adjusted_probability of each leg', () => {
  const row = leanHistoryRow({ snapshot_date: '2026-12-01', kind: 'deadline_cdf', dominant_prob: 0.4,
    legs: [{ id: 'x', label: 'March 31', deadline: '2027-03-31', raw_probability: 0.3, adjusted_probability: 0.31, volume: 5, midpoint_source: 'book' },
      { id: 'y', label: 'June 30', deadline: '2027-06-30', raw_probability: null }] });
  assert.deepEqual(row.record.snapshot.derived.legs, [
    { label: 'March 31', deadline: '2027-03-31', adjusted_probability: 0.31 },
    { label: 'June 30', deadline: '2027-06-30' },
  ]);
  assert.equal(row.dominant_prob, 0.4);
  assert.equal(row.legs, undefined);
});
