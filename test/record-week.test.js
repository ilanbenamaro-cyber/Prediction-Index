// test/record-week.test.js — PR P1-3: the 7-day "what we flagged, what paid" card on /track-record
// (lib/record-format.mjs weekSummary, components/record/TrackRecord.tsx WeekCard). Counts only, per kind, never a
// dollar figure; the window is the 7 days up to asOf by resolution time; the verdict reuses the panels' wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { weekSummary, trackRecordPage, publicTrackRecordPage, MIN_N_TO_CALL } from '../lib/record-format.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);

const AS_OF = '2026-12-19T12:00:00.000Z';
const at = (h) => new Date(Date.parse(AS_OF) - h * 3_600_000).toISOString();
let id = 0;
const row = (kind, status, hoursAgo, extra = {}) => ({
  key: `k${++id}`,
  kind,
  signalId: `s${id}`,
  basis: 'qualified',
  status,
  resolvedAt: at(hoursAgo),
  scoredAt: at(hoursAgo),
  shares: 100,
  cost: 90,
  fees: 1,
  paid: kind === 'edge' ? 100 : 0,
  promisedMet: null,
  won: null,
  ...extra,
});

test('window: the 7 days up to asOf (exclusive start, inclusive end), by resolution time; per kind, never mixed', () => {
  const rows = [
    row('edge', 'scored', 1, { promisedMet: true }),
    row('edge', 'scored', 167, { promisedMet: false }),
    row('edge', 'void', 20),
    row('edge', 'scored', 168, { promisedMet: true }), // exactly 7 days ago: outside (exclusive start)
    row('edge', 'scored', -1, { promisedMet: true }), // after asOf: outside
    row('calibration', 'scored', 5, { won: true, paid: 100 }),
    row('calibration', 'scored', 6, { won: false }),
    row('calibration', 'excluded', 7),
    row('calibration', 'scored', 400, { won: true }),
    { ...row('calibration', 'scored', 2, { won: true }), resolvedAt: null }, // no time: never counted in a window
  ];
  const w = weekSummary(rows, AS_OF);
  assert.equal(w.to, AS_OF);
  assert.equal(w.from, '2026-12-12T12:00:00.000Z');
  assert.deepEqual({ ...w.guaranteed, verdict: w.guaranteed.verdict.call }, { flagged: 3, settled: 2, hits: 1, void: 1, excluded: 0, verdict: 'too_early' });
  assert.equal(w.guaranteed.verdict.text, 'Too early to call (n = 2)', 'the panels’ wording, reused');
  assert.deepEqual(
    { ...w.statistical, verdict: w.statistical.verdict.text },
    { flagged: 3, settled: 2, hits: 1, void: 0, excluded: 1, verdict: 'Too early to call (n = 2)' },
  );
  assert.ok(MIN_N_TO_CALL > 2);
});

test('empty week and a bad asOf', () => {
  const w = weekSummary([row('edge', 'scored', 500, { promisedMet: true })], AS_OF);
  assert.deepEqual(w.guaranteed, { flagged: 0, settled: 0, hits: 0, void: 0, excluded: 0, verdict: null });
  assert.equal(weekSummary([], 'not a time'), null);
});

test('the page model carries the week (computed over every counted row, before paging); the public view keeps it', () => {
  const rows = Array.from({ length: 60 }, (_, i) => row('edge', 'scored', 1 + i, { promisedMet: true }));
  const v = {
    guaranteed: {},
    statistical: {},
    binsHeld: [],
    scored: rows,
    notCounted: [],
    notCountedLogged: 0,
    lastScoredAt: null,
    tableMissing: false,
    missingDisplay: 0,
  };
  const page = trackRecordPage(v, 1, {}, { asOf: AS_OF, source: 'display' });
  assert.equal(page.table.rows.length, 50, 'one page of rows');
  assert.equal(page.week.guaranteed.flagged, 60, 'the week counts all 60, not the page');
  // n = 60 ≥ MIN_N_TO_CALL and every row made 0.09/share (CI excludes 0): the same call the panels would make
  assert.equal(page.week.guaranteed.verdict.text, 'Ahead of the price paid (n = 60)');
  const pub = publicTrackRecordPage({ ...page, guaranteed: { open: 1 }, statistical: { open: 2 } });
  assert.deepEqual(pub.week, page.week);
});

test('WeekCard: counts per kind, the verdict line, dates; no dollar sign anywhere', async () => {
  const { WeekCard } = await import('../components/record/TrackRecord.tsx');
  const w = weekSummary(
    [row('edge', 'scored', 3, { promisedMet: true }), row('calibration', 'scored', 4, { won: false }), row('calibration', 'void', 5)],
    AS_OF,
  );
  const html = renderToStaticMarkup(createElement(WeekCard, { w }));
  assert.match(html, /<h2 id="rec-week-h" class="rec-week-title">Last 7 days: what we flagged, what paid<\/h2>/);
  assert.match(html, /settled Dec 12 – Dec 19 \(UTC\)/);
  assert.match(html, /data-field="week-hits-guaranteed">1 of 1</);
  assert.match(html, /<dt>Paid ≥ promised<\/dt>/);
  assert.match(html, /<dt>Won<\/dt>/);
  assert.match(html, /data-field="week-hits-statistical">0 of 1</);
  assert.match(html, /data-field="week-verdict-statistical" data-call="too_early">Too early to call \(n = 1\)</);
  assert.match(html, /\(\+1 void, 0 excluded\)/);
  assert.doesNotMatch(html.replace(/<[^>]+>/g, ''), /\$/, 'counts only: no dollar figure');
  const empty = renderToStaticMarkup(createElement(WeekCard, { w: weekSummary([], AS_OF) }));
  assert.match(empty, /Nothing settled in these 7 days\./);
  assert.equal(renderToStaticMarkup(createElement(WeekCard, { w: null })), '');
});
