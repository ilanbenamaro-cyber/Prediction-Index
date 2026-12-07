// test/screener-read.test.js — pure helpers behind the screener page (lib/screener-read.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventTitle, legLabels, tradeText, toRow, filterRows, sortRows, buildRows, parseParams, fmtAge, fmtCents, fmtPct, fmtDays, isStale, staleBanner, rowStatus, STALE_MS, SIZE_NOTE } from '../lib/screener-format.mjs';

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
  assert.equal(eventTitle([{ question: 'Alpha?' }, { question: 'Beta?' }]), 'Alpha? (+1 more)');
});

test('legLabels strip the shared prefix', () => {
  assert.deepEqual(legLabels(mk().legs), ['June 30?', 'March 31?']);
  // short shared prefix (< 3 words): full questions, no stripping
  const t = [{ question: 'Will Trump win the 2028 election?' }, { question: 'Will Vance win the 2028 election?' }];
  assert.equal(eventTitle(t), 'Will Trump win the 2028 election? (+1 more)');
  assert.deepEqual(legLabels(t), t.map((l) => l.question));
  // prefix fully contains one question: full questions for ALL legs
  const c = [{ question: 'Will X happen by' }, { question: 'Will X happen by June' }];
  assert.deepEqual(legLabels(c), ['Will X happen by', 'Will X happen by June']);
});

test('tradeText per family', () => {
  assert.equal(tradeText(mk()), 'YES June 30? + NO March 31?');
  const th = mk({ family: 'threshold', legs: [
    { side: 'YES', question: 'Will BTC be above 100k' }, { side: 'NO', question: 'Will BTC be above 90k' }] });
  assert.equal(tradeText(th), 'YES 100k + NO 90k');
  const ex = mk({ family: 'exclusive', legs: [
    { side: 'NO', question: 'The winner is A' }, { side: 'NO', question: 'The winner is B' }, { side: 'NO', question: 'The winner is C' }] });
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
  toRow(mk({ id: '1'.repeat(16), netPerShare: 0.05, net: 5, tradable: true }), NOW),
  toRow(mk({ id: '2'.repeat(16), netPerShare: 0.2, tradable: false, reason: 'fee_unknown' }), NOW),
  toRow(mk({ id: '3'.repeat(16), netPerShare: 0.1, net: 0.1, family: 'threshold', shares: 1, daysToResolution: 400 }), NOW),
];

test('filters: untradable hidden by default, family, minNetCents, minSizeUsd, withinDays', () => {
  assert.equal(filterRows(rows, {}).length, 2);
  assert.equal(filterRows(rows, { includeUntradable: true }).length, 3);
  assert.deepEqual(filterRows(rows, { family: 'threshold' }).map((r) => r.id), ['3'.repeat(16)]);
  assert.deepEqual(filterRows(rows, { minNetCents: 6 }).map((r) => r.id), ['3'.repeat(16)]);
  assert.deepEqual(filterRows(rows, { minSizeUsd: 50 }).map((r) => r.id), ['1'.repeat(16)]);
  assert.deepEqual(filterRows(rows, { withinDays: 60 }).map((r) => r.id), ['1'.repeat(16)]);
});

test('sort: net dollars desc (2026-12, was netPerShare), untradable after tradable', () => {
  const s = sortRows(rows);
  // row 1: 0.05/sh on the fixture's shares beats row 3: 0.10/sh on 1 share
  assert.deepEqual(s.map((r) => r.id), ['1'.repeat(16), '3'.repeat(16), '2'.repeat(16)]);
});

test('buildRows composes; scannedAt is max updated_at, null when empty', () => {
  const db = [{ id: 'x', edge: mk(), updated_at: '2026-12-01T11:00:00Z' }, { id: 'y', edge: mk({ id: 'c'.repeat(16) }), updated_at: '2026-12-01T11:30:00Z' }];
  const out = buildRows(db, {}, NOW);
  assert.equal(out.rows.length, 2);
  assert.equal(out.scannedAt, '2026-12-01T11:30:00.000Z');
  assert.deepEqual(buildRows([], {}, NOW), { rows: [], scannedAt: null, newestComputedAt: null, banner: null });
});

test('parseParams: strict, ignores junk', () => {
  assert.deepEqual(parseParams({ family: 'deadline', min: '3', size: '100', days: '30', all: '1', small: '1' }),
    { family: 'deadline', minNetCents: 3, minSizeUsd: 100, withinDays: 30, includeUntradable: true });
  assert.deepEqual(parseParams({ family: 'bogus', min: 'x' }), { minNetUsd: 1 }); // dust hidden by default (2026-12)
});

test('whitespace-only params are ignored, not parsed as 0', () => {
  assert.deepEqual(parseParams({ min: '  ', size: ' ', days: '\t', small: '1' }), {});
});

test('small-value floors', () => {
  assert.equal(fmtCents(0.0004), '<0.1¢'); assert.equal(fmtCents(0.08), '8.0¢');
  assert.equal(fmtCents(0), '0.0¢'); assert.equal(fmtCents(-0.0004), '-0.0¢');
  assert.equal(fmtPct(0.004), '<1%'); assert.equal(fmtPct(0.5), '50%'); assert.equal(fmtPct(0), '0%'); assert.equal(fmtPct(null), '—');
  assert.equal(fmtDays(0.04), '<0.1'); assert.equal(fmtDays(0), '0.0'); assert.equal(fmtDays(3.25), '3.3'); assert.equal(fmtDays(30), '30');
});

test('isStale: older than 3 min (strict) or unparseable', () => {
  assert.equal(STALE_MS, 180_000);
  assert.equal(isStale(new Date(NOW - 180_000).toISOString(), NOW), false);
  assert.equal(isStale(new Date(NOW - 180_001).toISOString(), NOW), true);
  assert.equal(isStale('garbage', NOW), true);
  assert.equal(isStale(new Date(NOW - 10_000).toISOString(), NOW), false);
});

test('dust: rows under $1 net are hidden only when minNetUsd is set (the page default)', () => {
  assert.deepEqual(filterRows(rows, { minNetUsd: 1 }).map((r) => r.id), ['1'.repeat(16)]);
  assert.equal(filterRows(rows, {}).length, 2);
});

test('event title prefers the stored gamma title; Polymarket link only with a slug', () => {
  assert.equal(toRow(mk({ eventTitle: 'Hyperbeat FDV one day after launch?', eventSlug: 'hyperbeat-fdv' }), NOW).event, 'Hyperbeat FDV one day after launch?');
  assert.equal(toRow(mk({ eventSlug: 'hyperbeat-fdv' }), NOW).polymarketUrl, 'https://polymarket.com/event/hyperbeat-fdv');
  assert.equal(toRow(mk(), NOW).polymarketUrl, null);
});

test('stale row: never tradable, neutral status, hidden by default like untradable', () => {
  const r = toRow(mk({ computedAt: new Date(NOW - 4 * 60_000).toISOString() }), NOW);
  assert.equal(r.stale, true);
  assert.equal(r.tradable, false);
  assert.deepEqual(rowStatus(r), { text: 'stale — not tradable now', tone: 'neutral' });
  assert.equal(filterRows([r], {}).length, 0);
  assert.equal(filterRows([r], { includeUntradable: true }).length, 1);
  const fresh = toRow(mk(), NOW);
  assert.equal(fresh.stale, false);
  assert.deepEqual(rowStatus(fresh), { text: 'tradable', tone: 'up' });
  assert.deepEqual(rowStatus(toRow(mk({ tradable: false, reason: 'deadline_unverified' }), NOW)),
    { text: 'untradable: deadline_unverified', tone: 'warn' });
  // a stale row sorts after a live tradable one
  assert.deepEqual(sortRows([r, fresh]).map((x) => x.stale), [false, true]);
});

test('staleBanner: newest computedAt older than 3 min -> banner with minutes; fresh/none -> null', () => {
  assert.equal(staleBanner(new Date(NOW - 7 * 60_000 - 5000).toISOString(), NOW),
    'Data is stale (last scan 7 min ago) — nothing here is tradable until the scan recovers.');
  assert.equal(staleBanner(new Date(NOW - 60_000).toISOString(), NOW), null);
  assert.equal(staleBanner(null, NOW), null);
  const db = [{ id: 'x', edge: mk({ computedAt: new Date(NOW - 10 * 60_000).toISOString() }), updated_at: '2026-12-01T11:50:00Z' },
    { id: 'y', edge: mk({ id: 'c'.repeat(16), computedAt: new Date(NOW - 5 * 60_000).toISOString() }), updated_at: '2026-12-01T11:55:00Z' }];
  const out = buildRows(db, {}, NOW);
  assert.equal(out.rows.length, 0); // both stale, hidden by default
  assert.equal(out.newestComputedAt, new Date(NOW - 5 * 60_000).toISOString());
  assert.match(out.banner, /last scan 5 min ago/);
});

test('size note: rows can share legs', () => {
  assert.equal(SIZE_NOTE, 'Rows can share legs, so sizes are not additive across rows.');
});

test('readAllPages: pages 1000 at a time until a short page, nothing cut off', async () => {
  const { readAllPages } = await import('../lib/screener-format.mjs');
  const all = Array.from({ length: 2345 }, (_, i) => ({ id: String(i).padStart(5, '0') }));
  const calls = [];
  const got = await readAllPages(async (from, to) => { calls.push([from, to]); return { data: all.slice(from, to + 1), error: null }; });
  assert.equal(got.length, 2345);
  assert.deepEqual(calls, [[0, 999], [1000, 1999], [2000, 2999]]);
  // exact multiple: one extra (empty) page, still complete
  const two = Array.from({ length: 2000 }, (_, i) => ({ id: i }));
  assert.equal((await readAllPages(async (f, t) => ({ data: two.slice(f, t + 1), error: null }))).length, 2000);
  await assert.rejects(readAllPages(async () => ({ data: null, error: { message: 'boom' } })), /boom/);
});
