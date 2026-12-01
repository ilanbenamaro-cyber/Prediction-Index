// test/screener-read.test.js — pure helpers behind the screener page (lib/screener-read.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventTitle, legLabels, tradeText, toRow, filterRows, sortRows, buildRows, parseParams, fmtAge } from '../lib/screener-read.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const mk = (o = {}) => ({
  id: 'a'.repeat(16), family: 'deadline', eventId: 'e1',
  legs: [
    { marketId: 'm1', token: 't1', side: 'YES', question: 'Will X happen by June 30?' },
    { marketId: 'm2', token: 't2', side: 'NO', question: 'Will X happen by March 31?' },
  ],
  payout: 1, maxLevels: 1, shares: 100, perShareCost: 0.9, gross: 10, net: 8, netPerShare: 0.08,
  annualized: 0.5, daysToResolution: 30, tradable: true, reason: null,
  booksSha256: 'b'.repeat(64), booksUsed: [[{ price: 0.5, size: 1 }], [{ price: 0.4, size: 1 }]],
  computedAt: '2026-12-01T11:59:30Z', ...o,
});

test('eventTitle: common word prefix; falls back to first question', () => {
  assert.equal(eventTitle(mk().legs), 'Will X happen by');
  assert.equal(eventTitle([{ question: 'Alpha?' }, { question: 'Beta?' }]), 'Alpha?');
});

test('legLabels strip the shared prefix', () => {
  assert.deepEqual(legLabels(mk().legs), ['June 30?', 'March 31?']);
});

test('tradeText per family', () => {
  assert.equal(tradeText(mk()), 'YES June 30? + NO March 31?');
  const th = mk({ family: 'threshold', legs: [
    { side: 'YES', question: 'BTC above 100k' }, { side: 'NO', question: 'BTC above 90k' }] });
  assert.equal(tradeText(th), 'YES 100k + NO 90k');
  const ex = mk({ family: 'exclusive', legs: [
    { side: 'NO', question: 'Winner is A' }, { side: 'NO', question: 'Winner is B' }, { side: 'NO', question: 'Winner is C' }] });
  assert.equal(tradeText(ex), 'NO A + NO B + NO C');
});

test('toRow maps columns', () => {
  const r = toRow(mk(), NOW);
  assert.equal(r.sizeUsd, 90);
  assert.equal(r.href, '/edge/' + 'a'.repeat(16));
  assert.equal(r.ageSec, 30);
  assert.equal(r.netPerShare, 0.08);
  assert.equal(r.tradable, true);
});

test('fmtAge', () => {
  assert.equal(fmtAge(30), '30s'); assert.equal(fmtAge(300), '5m'); assert.equal(fmtAge(7200), '2h'); assert.equal(fmtAge(null), '—');
});

const rows = [
  toRow(mk({ id: '1'.repeat(16), netPerShare: 0.05, tradable: true }), NOW),
  toRow(mk({ id: '2'.repeat(16), netPerShare: 0.2, tradable: false, reason: 'fee_unknown' }), NOW),
  toRow(mk({ id: '3'.repeat(16), netPerShare: 0.1, family: 'threshold', shares: 1, daysToResolution: 400 }), NOW),
];

test('filters: untradable hidden by default, family, minNetCents, minSizeUsd, withinDays', () => {
  assert.equal(filterRows(rows, {}).length, 2);
  assert.equal(filterRows(rows, { includeUntradable: true }).length, 3);
  assert.deepEqual(filterRows(rows, { family: 'threshold' }).map((r) => r.id), ['3'.repeat(16)]);
  assert.deepEqual(filterRows(rows, { minNetCents: 6 }).map((r) => r.id), ['3'.repeat(16)]);
  assert.deepEqual(filterRows(rows, { minSizeUsd: 50 }).map((r) => r.id), ['1'.repeat(16)]);
  assert.deepEqual(filterRows(rows, { withinDays: 60 }).map((r) => r.id), ['1'.repeat(16)]);
});

test('sort: netPerShare desc, untradable after tradable', () => {
  const s = sortRows(rows);
  assert.deepEqual(s.map((r) => r.id), ['3'.repeat(16), '1'.repeat(16), '2'.repeat(16)]);
});

test('buildRows composes; scannedAt is max updated_at, null when empty', () => {
  const db = [{ id: 'x', edge: mk(), updated_at: '2026-12-01T11:00:00Z' }, { id: 'y', edge: mk({ id: 'c'.repeat(16) }), updated_at: '2026-12-01T11:30:00Z' }];
  const out = buildRows(db, {}, NOW);
  assert.equal(out.rows.length, 2);
  assert.equal(out.scannedAt, '2026-12-01T11:30:00.000Z');
  assert.deepEqual(buildRows([], {}, NOW), { rows: [], scannedAt: null });
});

test('parseParams: strict, ignores junk', () => {
  assert.deepEqual(parseParams({ family: 'deadline', min: '3', size: '100', days: '30', all: '1' }),
    { family: 'deadline', minNetCents: 3, minSizeUsd: 100, withinDays: 30, includeUntradable: true });
  assert.deepEqual(parseParams({ family: 'bogus', min: 'x' }), {});
});
