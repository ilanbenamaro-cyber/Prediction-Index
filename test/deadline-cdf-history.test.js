// test/deadline-cdf-history.test.js — Task 6: a deadline_cdf record's history row + headline.
// Headline = adjusted F at the LAST curve leg, stored in the SAME dominant_prob column the nested-deadline
// categorical boards use (their longest-horizon RAW probability), so velocity stays one series across a kind flip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHistoryRow, headlineValue, linregSlope, deriveVelocity, detectJumps, headlineChange, deadlineCdfSegment, leanSelect, leanHistoryRow } from '../lib/market-history.mjs';
import { headlineDisplay } from '../lib/market-scan.mjs';

const leg = (label, deadline, raw, adj) => ({
  id: label, label, deadline, raw_probability: raw, ...(adj != null ? { adjusted_probability: adj } : {}),
  volume: 100, midpoint_source: 'book',
});
const cdfRecord = (legs) => ({ snapshot: { source: { raw_sha256: 'x' }, derived: { kind: 'deadline_cdf', legs } } });
const dayMs = 86_400_000;
const dateAt = (i) => new Date(i * dayMs).toISOString().slice(0, 10);

test('deadline_cdf row: dominant_prob = adjusted F at the last curve leg, label = that leg', () => {
  const rec = cdfRecord([
    leg('March 31', '2027-04-01T03:59:00Z', 0.20, 0.20),
    leg('June 30', '2027-07-01T03:59:00Z', 0.40, 0.42),
    leg('Dec 31', '2028-01-01T04:59:00Z', 0.60, 0.55),
  ]);
  const row = buildHistoryRow('m1', rec, '2026-12-17', 'cron', 18);
  assert.equal(row.kind, 'deadline_cdf');
  assert.equal(row.dominant_outcome, 'Dec 31');
  assert.equal(row.dominant_prob, 0.55);
});

test('deadline_cdf row: last curve leg = last leg WITH an adjusted probability; never a raw fallback', () => {
  const skipped = cdfRecord([
    leg('March 31', '2027-04-01T03:59:00Z', 0.20, 0.20),
    leg('June 30', '2027-07-01T03:59:00Z', 0.40, 0.41),
    leg('Dec 31', '2028-01-01T04:59:00Z', 0.90),
  ]);
  const r1 = buildHistoryRow('m1', skipped, '2026-12-17', 'cron');
  assert.equal(r1.dominant_outcome, 'June 30');
  assert.equal(r1.dominant_prob, 0.41);

  const none = cdfRecord([leg('March 31', '2027-04-01T03:59:00Z', 0.2), leg('June 30', '2027-07-01T03:59:00Z', 0.4)]);
  const r2 = buildHistoryRow('m1', none, '2026-12-17', 'cron');
  assert.equal(r2.dominant_prob, null);
  assert.equal(r2.dominant_outcome, null);
  assert.equal(headlineValue(r2), null);
});

test('headlineValue treats deadline_cdf like categorical (reads dominant_prob)', () => {
  assert.equal(headlineValue({ kind: 'deadline_cdf', dominant_prob: 0.55 }), 0.55);
  assert.equal(headlineValue({ kind: 'deadline_cdf', dominant_prob: null }), null);
});

test('watchlist headline display for deadline_cdf = adjusted F at the last curve leg', () => {
  const rec = cdfRecord([leg('A', '2027-04-01T03:59:00Z', 0.2, 0.2), leg('B', '2027-07-01T03:59:00Z', 0.9, 0.553)]);
  assert.equal(headlineDisplay('deadline_cdf', null, rec), '55%');
  assert.equal(headlineDisplay('deadline_cdf', null, cdfRecord([leg('A', '2027-04-01T03:59:00Z', 0.2)])), '—');
});

// A row as the DB returns it (history rows carry `record`).
const rowOf = (i, record) => ({ ...buildHistoryRow('m1', record, dateAt(i), 'cron', 18), record });
const nested = (rawHeadline) => ({ snapshot: { source: {}, derived: {
  kind: 'categorical', exclusivity: { verdict: 'nested_deadline', headline: { label: 'Dec 31', raw_probability: rawHeadline } } } } });
const cdfAt = (adj) => cdfRecord([leg('A', '2027-04-01T03:59:00Z', 0.1, 0.1), leg('Dec 31', '2028-01-01T04:59:00Z', adj, adj)]);

test('kind flip: nested categorical then deadline_cdf is one continuous series', () => {
  const rows = [nested(0.50), nested(0.51), nested(0.52), cdfAt(0.53), cdfAt(0.54)].map((r, i) => rowOf(i, r));
  assert.deepEqual(rows.map((r) => r.dominant_prob), [0.50, 0.51, 0.52, 0.53, 0.54]);
  const pts = rows.map((r, i) => ({ x: i, y: headlineValue(r) }));
  assert.ok(Math.abs(linregSlope(pts) - 0.01) < 1e-9);
  // F2: same last leg ('Dec 31') on both sides of the flip → one series end to end
  assert.equal(deadlineCdfSegment(rows).length, 5);
  assert.equal(detectJumps(rows).hasRecentJump, false);
  const v = deriveVelocity([...rows, ...[0.55, 0.56].map((a, k) => rowOf(5 + k, cdfAt(a)))]);
  assert.equal(v.status, 'ok');
  assert.equal(v.days_have, 7);
});

test('kind flip deadline_cdf -> categorical -> deadline_cdf still yields one velocity series', () => {
  const recs = [cdfAt(0.40), cdfAt(0.41), cdfAt(0.42), nested(0.43), cdfAt(0.44), cdfAt(0.45), cdfAt(0.46)];
  const rows = recs.map((r, i) => rowOf(i, r));
  const ys = rows.map(headlineValue);
  assert.deepEqual(ys, [0.40, 0.41, 0.42, 0.43, 0.44, 0.45, 0.46]);
  assert.ok(Math.abs(linregSlope(ys.slice(0, 3).map((y, i) => ({ x: i, y }))) - 0.01) < 1e-9);
  const v = deriveVelocity(rows);
  assert.equal(v.status, 'ok');
  assert.equal(v.days_have, 7);           // all seven rows, none dropped at the flips
  assert.ok(Math.abs(v.slope - 0.01 / dayMs * dayMs) < 1e-9);
  assert.equal(v.trend, 'rising');
});

// ── final review F1/F2: only the comparable trailing run feeds a deadline_cdf page ───────────

const survivalRow = (i, median) => ({ snapshot_date: dateAt(i), snapshot_hour: 0, source: 'backfill', kind: 'survival', implied_median: median });

test('F1: N survival ($) rows then M deadline_cdf rows → only the M cdf rows are used (no $ values, no jump)', () => {
  const rows = [...[150000, 151000, 152000, 153000].map((m, i) => survivalRow(i, m)),
    ...[0.40, 0.41, 0.42, 0.43, 0.44, 0.45, 0.46].map((a, k) => rowOf(4 + k, cdfAt(a)))];
  const seg = deadlineCdfSegment(rows);
  assert.deepEqual(seg.map((r) => r.kind), Array(7).fill('deadline_cdf'));
  assert.ok(seg.every((r) => headlineValue(r) < 1));
  assert.equal(detectJumps(rows).hasRecentJump, false);
  const v = deriveVelocity(rows);
  assert.equal(v.status, 'ok');
  assert.equal(v.days_have, 7);
  assert.equal(v.trend, 'rising');
  assert.ok(Math.abs(v.change - 0.06) < 1e-9);
  assert.ok(Math.abs(headlineChange(rows, 30) - 0.06) < 1e-9); // the nearest prior is the first cdf row, never a $ row
});

test('F1: N nested categorical rows then M deadline_cdf rows on the same last leg → N+M used', () => {
  const rows = [nested(0.40), nested(0.41), nested(0.42), cdfAt(0.43), cdfAt(0.44), cdfAt(0.45), cdfAt(0.46)].map((r, i) => rowOf(i, r));
  assert.equal(deadlineCdfSegment(rows).length, 7);
  assert.equal(deriveVelocity(rows).days_have, 7);
});

test('F1: a non-nested (exclusive) categorical row before the cdf run is cut', () => {
  const excl = { snapshot: { source: {}, derived: { kind: 'categorical', dominant_outcome: 'Dec 31', dominant_prob: 0.4 } } };
  const rows = [excl, cdfAt(0.43), cdfAt(0.44)].map((r, i) => rowOf(i, r));
  assert.equal(deadlineCdfSegment(rows).length, 2);
});

test('F1: a market whose latest row is not deadline_cdf is untouched', () => {
  const rows = [...[0.4, 0.41].map((a, i) => rowOf(i, cdfAt(a))), survivalRow(2, 150000)];
  assert.equal(deadlineCdfSegment(rows), rows);
});

test('F2: nested → cdf with a DIFFERENT last leg → a cut: no jump, velocity uses only the cdf run', () => {
  // nested headline 'Dec 31' at 0.70; the cdf headline is a different (earlier) last curve leg at 0.30
  const cdfOther = (adj) => cdfRecord([leg('A', '2027-04-01T03:59:00Z', 0.1, 0.1), leg('June 30', '2027-07-01T03:59:00Z', adj, adj)]);
  const recs = [nested(0.70), nested(0.70), nested(0.70), nested(0.70), cdfOther(0.30), cdfOther(0.31), cdfOther(0.32)];
  const rows = recs.map((r, i) => rowOf(i, r));
  assert.equal(deadlineCdfSegment(rows).length, 3);
  assert.equal(detectJumps(rows).hasRecentJump, false);
  const v = deriveVelocity(rows);
  assert.equal(v.status, 'collecting');
  assert.equal(v.days_have, 3);
});

test('F1: the deadline_cdf lean read projects exclusivity, so nested categorical rows can join the run', () => {
  assert.match(leanSelect('deadline_cdf'), /exclusivity:record->snapshot->derived->exclusivity/);
  const r = leanHistoryRow({ snapshot_date: dateAt(0), kind: 'categorical', dominant_outcome: 'Dec 31', dominant_prob: 0.4,
    exclusivity: { verdict: 'nested_deadline' }, legs: null });
  const rows = [r, rowOf(1, cdfAt(0.41))];
  assert.equal(deadlineCdfSegment(rows).length, 2);
});

// ── R15: a deadline_cdf → deadline_cdf change of the last curve leg is a cut; a null-headline day is skipped ──

const cdfLast = (label, adj) => cdfRecord([leg('A', '2027-04-01T03:59:00Z', 0.1, 0.1), leg(label, '2028-01-01T04:59:00Z', adj, adj)]);
const cdfUnpriced = () => cdfRecord([leg('A', '2027-04-01T03:59:00Z', 0.1), leg('Dec 31', '2028-01-01T04:59:00Z', null)]);

test('R15: a cdf series whose last curve leg changes → cut: no jump, velocity collecting on the new leg only', () => {
  const recs = [cdfLast('Dec 31', 0.70), cdfLast('Dec 31', 0.70), cdfLast('Dec 31', 0.70), cdfLast('Dec 31', 0.70),
    cdfLast('June 30', 0.30), cdfLast('June 30', 0.31), cdfLast('June 30', 0.32)];
  const rows = recs.map((r, i) => rowOf(i, r));
  assert.deepEqual(deadlineCdfSegment(rows).map((r) => r.dominant_outcome), ['June 30', 'June 30', 'June 30']);
  assert.equal(detectJumps(rows).hasRecentJump, false);
  const v = deriveVelocity(rows);
  assert.equal(v.status, 'collecting');
  assert.equal(v.days_have, 3);
});

test('R15: one null-headline day between same-leg cdf rows does not reset the series', () => {
  const recs = [cdfLast('Dec 31', 0.40), cdfLast('Dec 31', 0.41), cdfLast('Dec 31', 0.42), cdfUnpriced(),
    cdfLast('Dec 31', 0.44), cdfLast('Dec 31', 0.45), cdfLast('Dec 31', 0.46), cdfLast('Dec 31', 0.47)];
  const rows = recs.map((r, i) => rowOf(i, r));
  assert.equal(rows[3].dominant_outcome, null);
  assert.equal(deadlineCdfSegment(rows).length, 8);
  const v = deriveVelocity(rows);
  assert.equal(v.status, 'ok');
  assert.equal(v.days_have, 7); // 8 rows, the unpriced day carries no point
});

test('R15: a null-headline day does not bridge two different legs', () => {
  const recs = [cdfLast('Dec 31', 0.70), cdfLast('Dec 31', 0.70), cdfUnpriced(), cdfLast('June 30', 0.30), cdfLast('June 30', 0.31)];
  const rows = recs.map((r, i) => rowOf(i, r));
  assert.deepEqual(deadlineCdfSegment(rows).map((r) => r.dominant_outcome), [null, 'June 30', 'June 30']);
  assert.equal(detectJumps(rows).hasRecentJump, false);
});
