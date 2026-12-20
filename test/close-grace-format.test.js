// test/close-grace-format.test.js — the read/format side of the close grace (plan R2, 0028): a row missing at the
// last scan is untradable with neutral "missing at last scan" text; gaps show on the open spell; readers cap events
// at 200 and say "older events omitted"; every reader tolerates 0028 missing (42703 -> old behaviour, loudly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './helpers/fake-postgrest.mjs';
import { readOpportunitiesData } from '../lib/opportunities-list-read.mjs';
import { edgeItem, calItem, buildOpportunities, parseOppParams, MISSING_TEXT } from '../lib/opportunities-format.mjs';
import { edgeStatus, historySpells, gapsText, HISTORY_LIMIT, OLDER_OMITTED_TEXT, capEvents } from '../lib/edge-format.mjs';
import { readCurrentRow } from '../lib/signal-log-store.mjs';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const iso = (ms) => new Date(NOW - ms).toISOString();
const edge = (id, o = {}) => ({
  id,
  family: 'threshold',
  eventTitle: 'T',
  eventSlug: 's',
  legs: [
    { side: 'YES', question: 'q1', slug: 'a' },
    { side: 'NO', question: 'q2', slug: 'b' },
  ],
  net: 5,
  netPerShare: 0.05,
  shares: 100,
  perShareCost: 0.9,
  daysToResolution: 10,
  annualized: 0.2,
  tradable: true,
  computedAt: iso(30_000),
  reason: null,
  booksUsed: [[{ price: 0.4, size: 1 }], [{ price: 0.5, size: 1 }]],
  ...o,
});
const signal = (id, o = {}) => ({
  id,
  kind: 'calibration',
  marketId: '1',
  question: 'q',
  side: 'NO',
  ask: 0.9,
  bin: { rate: 0.95, lo: 0.92, hi: 0.97, n: 300 },
  binKey: 'k',
  binsVersion: 'v',
  evPerShare: 0.03,
  shares: 100,
  perShareCost: 0.9,
  daysToEnd: 20,
  tradable: true,
  computedAt: iso(30_000),
  reason: null,
  ...o,
});
const a = '1'.repeat(16),
  b = '2'.repeat(16),
  c = '3'.repeat(16);

test('edgeItem / calItem: absent_scans > 0 -> untradable, missing, value kept; 0 or absent column -> unchanged', () => {
  const it = edgeItem({ edge: edge(a), absent_scans: 1, first_seen_at: iso(600_000) }, { nowMs: NOW });
  assert.equal(it.tradable, false);
  assert.equal(it.missing, true);
  assert.equal(it.absentScans, 1);
  assert.equal(it.stale, false);
  assert.equal(it.valueUsd, 5);
  const ok = edgeItem({ edge: edge(a), first_seen_at: iso(600_000) }, { nowMs: NOW });
  assert.equal(ok.tradable, true);
  assert.equal(ok.missing, false);
  const s = calItem({ signal: signal(b), absent_scans: 2 }, { nowMs: NOW });
  assert.equal(s.tradable, false);
  assert.equal(s.missing, true);
  assert.equal(MISSING_TEXT, 'missing at last scan');
});

test('a missing edge is never the headline and is hidden from the default list (shown with "Show untradable")', () => {
  const v = buildOpportunities({ edgeRows: [{ edge: edge(a, { net: 9 }), absent_scans: 1 }, { edge: edge(b) }], filters: parseOppParams({}), nowMs: NOW });
  assert.equal(v.best.id, b);
  assert.deepEqual(
    v.table.map((x) => x.id),
    [b],
  );
  assert.equal(v.counts.hiddenUntradable, 1);
  const all = buildOpportunities({
    edgeRows: [{ edge: edge(a, { net: 9 }), absent_scans: 1 }, { edge: edge(b) }],
    filters: parseOppParams({ all: '1' }),
    nowMs: NOW,
  });
  assert.deepEqual(
    all.table.map((x) => x.id),
    [b, a],
  ); // tradable first
});

test('readOpportunitiesData marks absent rows from absent_scans > 0; 0028 missing -> none marked, loud fallback', async () => {
  const T = {
    edges_current: [
      { id: a, edge: edge(a), logged_edge: edge(a), first_seen_at: iso(1e6), updated_at: iso(1e4), absent_scans: 2, gaps: 1 },
      { id: b, edge: edge(b), logged_edge: edge(b), first_seen_at: iso(1e6), updated_at: iso(1e4), absent_scans: 0, gaps: 0 },
    ],
    calibration_current: [{ id: c, signal: signal(c), logged_signal: signal(c), first_seen_at: iso(1e6), updated_at: iso(1e4), absent_scans: 1, gaps: 0 }],
    edge_events: [],
    calibration_events: [],
    calibration_bins: [],
  };
  const logs = [];
  const d = await readOpportunitiesData(fakeDb(T, { missing: ['edges_list', 'calibration_list'] }), { now: () => NOW, log: (m) => logs.push(m) });
  assert.equal(d.edgeRows.find((r) => r.edge.id === a).absent_scans, 2);
  assert.equal('absent_scans' in d.edgeRows.find((r) => r.edge.id === b), false);
  assert.equal(d.calRows[0].absent_scans, 1);
  assert.ok(!logs.some((m) => /absent_scans/.test(m)));

  const pre = structuredClone(T);
  for (const t of ['edges_current', 'calibration_current'])
    for (const r of pre[t]) {
      delete r.absent_scans;
      delete r.gaps;
    }
  const logs2 = [];
  const d2 = await readOpportunitiesData(
    fakeDb(pre, {
      missing: ['edges_list', 'calibration_list'],
      missingColumns: { edges_current: ['absent_scans', 'gaps'], calibration_current: ['absent_scans', 'gaps'] },
    }),
    { now: () => NOW, log: (m) => logs2.push(m) },
  );
  assert.ok(d2.edgeRows.every((r) => !('absent_scans' in r)));
  assert.ok(
    logs2.some((m) => /OPPORTUNITIES FALLBACK: edges_current\.absent_scans missing \(42703\).*apply migration 0028/.test(m)),
    logs2.join('\n'),
  );
  assert.equal(d2.source, 'fallback');
  // any other error on that read still throws
  await assert.rejects(
    readOpportunitiesData(
      fakeDb(T, {
        missing: ['edges_list', 'calibration_list'],
        hooks: {
          'edges_current:select': (_T, q) => (/absent_scans/.test(q.cols) ? { code: '57014', message: 'statement timeout' } : null),
        },
      }),
      { now: () => NOW, log: () => {} },
    ),
    /statement timeout/,
  );
});

test('edgeStatus: missing at last scan is neutral and outranks stale / tradable', () => {
  assert.deepEqual(edgeStatus(edge(a), { current: true, nowMs: NOW, absentScans: 1 }), {
    text: 'missing at last scan — not tradable now (1 scan)',
    tone: 'neutral',
  });
  assert.equal(edgeStatus(edge(a), { current: true, nowMs: NOW }).tone, 'up');
  assert.equal(edgeStatus(edge(a), { current: false, nowMs: NOW, absentScans: 2 }).text, 'closed (no longer current)');
});

test('historySpells: openGaps lands on the open spell only; closed spells have gaps null', () => {
  const ev = (seq, kind, at) => ({ seq, kind, at, edge: edge(a) });
  const evs = [ev(1, 'opened', '2026-12-18T00:00:00Z'), ev(2, 'closed', '2026-12-18T01:00:00Z'), ev(3, 'opened', '2026-12-18T05:00:00Z')];
  const s = historySpells(evs, { openGaps: 3 });
  assert.equal(s[0].open, true);
  assert.equal(s[0].gaps, 3);
  assert.equal(s[1].open, false);
  assert.equal(s[1].gaps, null);
  assert.equal(historySpells(evs)[0].gaps, 0);
  assert.equal(gapsText(0), null);
  assert.equal(gapsText(1), '1 gap (missing ≤ 2 scans)');
  assert.equal(gapsText(2), '2 gaps (missing ≤ 2 scans)');
});

test('capEvents: 200 kept, olderOmitted only when a 201st row came back', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ seq: n - i }));
  assert.equal(HISTORY_LIMIT, 200);
  assert.equal(OLDER_OMITTED_TEXT, 'older events omitted');
  assert.deepEqual([capEvents(rows(200)).events.length, capEvents(rows(200)).olderOmitted], [200, false]);
  const c201 = capEvents(rows(201));
  assert.deepEqual([c201.events.length, c201.olderOmitted, c201.events[0].seq], [200, true, 201]);
  assert.deepEqual(capEvents(null), { events: [], olderOmitted: false });
});

test('readCurrentRow: grace columns when present; 42703 -> old columns + loud log; other errors pass through', async () => {
  const row = { id: a, edge: edge(a), first_seen_at: 't0', updated_at: 't1', absent_scans: 1, gaps: 2 };
  const r = await readCurrentRow(fakeDb({ edges_current: [row] }), 'edges_current', 'id, edge, first_seen_at, updated_at', a, () => {});
  assert.equal(r.data.absent_scans, 1);
  assert.equal(r.data.gaps, 2);
  const logs = [];
  const { absent_scans: _x, gaps: _y, ...old } = row;
  void _x;
  void _y;
  const r2 = await readCurrentRow(
    fakeDb({ edges_current: [old] }, { missingColumns: { edges_current: ['absent_scans', 'gaps'] } }),
    'edges_current',
    'id, edge, first_seen_at, updated_at',
    a,
    (m) => logs.push(m),
  );
  assert.equal(r2.error, null);
  assert.equal(r2.data.id, a);
  assert.equal('absent_scans' in r2.data, false);
  assert.match(logs[0], /READ FALLBACK: edges_current\.absent_scans\/gaps missing \(42703\) — apply migration 0028/);
});
