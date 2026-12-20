// test/track-record-v2.test.js — the /track-record layout (plan 10.6, PR 5.7; audit VX P1-1 record, PR P1-3 page).
// Renders TrackRecordView from fixtures (scripts/dev/tsx-hooks.mjs) and checks: the header copy; a small-n record says
// "Too early to call"; no dollar figure is a sum of others (test/helpers/dollar-sums.mjs) and the panels carry no
// dollar figure at all; the two panels never share a colour; the kind / status filters select exactly their rows and
// link with URL state; RecordBars plots the stored monthly counts; the CSV link stays hidden until PR 6.3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildTrackRecord,
  trackRecordPage,
  filterRows,
  kindParam,
  statusParam,
  RECORD_CSV_HREF,
  RECORD_KINDS,
  RECORD_STATUSES,
  MIN_N_TO_CALL,
} from '../lib/record-format.mjs';
import { recordWorld, logsOf } from './helpers/record-fixture.mjs';
import { dollarFigures, summedFigures } from './helpers/dollar-sums.mjs';
import { chainTails } from '../lib/record-store.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { TrackRecordView } = await import('../components/record/TrackRecordView.tsx');

const AS_OF = '2026-12-19T14:00:00.000Z';
// seed 5 = the gallery's record world; seed 2 has every status (scored, void, excluded, not counted) in both kinds
const world = (seed = 5) => {
  const { T } = recordWorld(seed);
  return { T, v: buildTrackRecord({ scores: T.signal_scores, logs: logsOf(T) }) };
};
const render = (page) => renderToStaticMarkup(createElement(TrackRecordView, { v: page }));
const pageOf = (v, filter = {}, p = 1) => trackRecordPage(v, p, filter, { asOf: AS_OF, source: 'display' });

/** The two panels' markup: guaranteed from its section to the statistical one, statistical up to the rows. */
function panels(html) {
  const open = (field) => html.lastIndexOf('<section', html.indexOf(`data-field="${field}"`));
  const g = open('card-guaranteed');
  const s = open('card-statistical');
  const rows = open('record-rows-section');
  assert.ok(g > 0 && s > g && rows > s, 'panels found in order');
  return { guaranteed: html.slice(g, s), statistical: html.slice(s, rows) };
}

/** Every colour a fragment uses besides neutral text: kind classes / tokens and chart series. Loss red (tone-r) is
 *  excluded on purpose: R3 lets a realized loss be red anywhere. */
function colours(html) {
  const out = new Set();
  for (const m of html.matchAll(/\b(tone-g|tone-s|card-g|card-s|kind-badge-g|kind-badge-s|btn-g|btn-s|rec-badge is-g|rec-badge is-s)\b/g)) {
    out.add(/-g\b|is-g/.test(m[1]) ? 'kind:guaranteed' : 'kind:statistical');
  }
  for (const m of html.matchAll(/data-s="(1|2|3)"/g)) out.add(`series:${m[1]}`);
  return out;
}

test('header: "Every signal we logged, scored once it settled · since 2026-12-07 · as of 14:00 UTC"', () => {
  const html = render(pageOf(world().v));
  const text = html.replace(/<[^>]+>/g, '');
  assert.match(text, /Every signal we logged, scored once it settled · since 2026-12-07 · as of 14:00 UTC/);
  assert.match(html, /<h1 class="page-title">Track record<\/h1>/);
});

test('small-n: a record under the call threshold says "Too early to call (n = N)" in the statistical panel', () => {
  const { T } = recordWorld(5, { nEdges: 4, nCal: 6 });
  const v = buildTrackRecord({ scores: T.signal_scores, logs: logsOf(T) });
  const n = v.statistical.scored;
  assert.ok(n > 0 && n < MIN_N_TO_CALL, `fixture is small-n (${n})`);
  const { statistical } = panels(render(pageOf(v)));
  assert.match(statistical, new RegExp(`data-field="verdict-statistical" data-call="too_early"><b>Too early to call \\(n = ${n}\\)</b>`));
  // the gallery's own fixture is small-n too, so the gallery shows the same wording
  const g = world().v;
  assert.ok(g.statistical.scored < MIN_N_TO_CALL);
  assert.match(render(pageOf(g)), /Too early to call \(n = \d+\)/);
});

test('no dollar total: outside the table no $ figure is a sum; in the table every $ figure is a per-row value', () => {
  const { v } = world(2);
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const cents = (x) => Math.round(Math.abs(x) * 100);
  for (const status of RECORD_STATUSES) {
    for (const kind of RECORD_KINDS) {
      const page = pageOf(v, { kind, status });
      const html = render(page);
      const p = panels(html);
      assert.doesNotMatch(p.guaranteed + p.statistical, /\$/, `${kind}/${status}: a $ figure in a panel`);
      // the page without the per-row table: only copy ("≥ $1"), never a computed amount, and no sums
      const a = html.indexOf('<table class="opp-table rec-table"');
      const outside = a < 0 ? html : html.slice(0, a) + html.slice(html.indexOf('</table>', a));
      assert.deepEqual(summedFigures(dollarFigures(outside)), [], `${kind}/${status}: a summed $ figure outside the table`);
      assert.ok(
        dollarFigures(outside).every((c) => c === 100),
        `${kind}/${status}: only the $1 rule outside the table`,
      );
      if (a < 0) continue;
      // inside: each $ cell is one row's cost, paid or P&L; no per-field total over the shown rows appears
      const table = html.slice(a, html.indexOf('</table>', a));
      const rowCents = new Set(page.table.rows.flatMap((r) => [r.cost, r.paid, r.pnl].filter((x) => x != null).map(cents)));
      for (const c of dollarFigures(table)) assert.ok(rowCents.has(c), `${kind}/${status}: $ figure ${c}¢ is not a row value`);
      for (const field of ['cost', 'paid', 'pnl', 'fees']) {
        const total = cents(sum(page.table.rows.map((r) => r[field] ?? 0)));
        if (total === 0 || rowCents.has(total)) continue; // a coincidence with a row value is not a total
        assert.ok(!dollarFigures(html).includes(total), `${kind}/${status}: the ${field} total appears`);
      }
    }
  }
});

test('panels never share a colour: each uses only its own kind colour and its own chart series', () => {
  const { guaranteed, statistical } = panels(render(pageOf(world().v)));
  const g = colours(guaranteed);
  const s = colours(statistical);
  assert.ok(g.has('kind:guaranteed') && g.has('series:1'), `guaranteed panel colours: ${[...g]}`);
  assert.ok(s.has('kind:statistical') && s.has('series:2'), `statistical panel colours: ${[...s]}`);
  assert.deepEqual(
    [...g].filter((c) => s.has(c)),
    [],
    'a colour appears in both panels',
  );
  assert.ok(![...g].includes('kind:statistical') && ![...s].includes('kind:guaranteed'), 'a kind colour crossed panels');
});

test('rows table: outside the panels a gain is neutral (no kind colour on P&L / return cells)', () => {
  const html = render(pageOf(world().v));
  const table = html.slice(html.indexOf('data-field="record-rows"'));
  for (const m of table.matchAll(/<td class="r num ([^"]*)"/g)) assert.doesNotMatch(m[1], /tone-[gs]/);
  assert.match(table, /<caption class="rec-caption">\d+ rows, newest first: all kinds, all counted<\/caption>/);
  assert.match(table, /<th scope="row" class="rec-row-head">/);
});

test('filters: each kind / status selects exactly its rows; the params clamp to the enums', () => {
  const { v } = world(2);
  const KIND_OF = { guaranteed: 'edge', statistical: 'calibration' };
  for (const status of RECORD_STATUSES) {
    for (const kind of RECORD_KINDS) {
      const rows = filterRows(v, { kind, status });
      const base = status === 'not-counted' ? v.notCounted : v.scored;
      const want = base.filter(
        (r) => (kind === 'all' || r.kind === KIND_OF[kind]) && (status === 'counted' || status === 'not-counted' || r.status === status),
      );
      assert.deepEqual(
        rows.map((r) => r.key),
        want.map((r) => r.key),
        `${kind}/${status}`,
      );
      const page = pageOf(v, { kind, status });
      assert.equal(page.table.total, want.length);
      assert.deepEqual(
        page.table.rows.map((r) => r.key),
        want.slice(0, 50).map((r) => r.key),
      );
    }
  }
  // every counted status is non-empty in the fixture, so the filters are really exercised
  for (const s of ['scored', 'void', 'excluded', 'not-counted']) assert.ok(filterRows(v, { status: s }).length > 0, s);
  assert.equal(kindParam('nope'), 'all');
  assert.equal(statusParam(undefined), 'counted');
  assert.equal(statusParam('not-counted'), 'not-counted');
});

test('filters render as URL-state links: the selected chip is aria-current; the table shows only that status', () => {
  const { v } = world(2);
  const html = render(pageOf(v, { kind: 'statistical', status: 'excluded' }));
  assert.match(html, /<nav class="filter-chips" aria-label="Filter rows" data-field="record-filters">/);
  assert.match(
    html,
    /href="\/track-record\?kind=statistical&amp;status=excluded" aria-current="true">Excluded<\/a>|class="chip is-on" aria-current="true"[^>]*>Excluded</,
  );
  assert.match(html, /href="\/track-record\?status=excluded"[^>]*>All kinds</);
  assert.match(html, /href="\/track-record\?kind=statistical"[^>]*>All counted</);
  const statuses = [...html.matchAll(/<tr [^>]*data-kind="([a-z]+)" data-status="([a-z]+)"/g)];
  assert.ok(statuses.length > 0);
  for (const [, kind, status] of statuses) assert.ok(kind === 'calibration' && status === 'excluded', `${kind}/${status}`);
  // not counted: the hypothetical rows, with the explanation
  const nc = render(pageOf(v, { status: 'not-counted' }));
  assert.match(nc, /data-field="not-counted"/);
  assert.match(nc, /hypothetical: not counted/);
});

test('RecordBars plots the stored counts: monthly bars = signal_scores.scored_at months of the live scored rows', () => {
  const { T, v } = world();
  const { tails } = chainTails(T.signal_scores);
  for (const [panel, kind, hitField] of [
    ['guaranteed', 'edge', 'promised_met'],
    ['statistical', 'calibration', 'won'],
  ]) {
    const live = [...tails.values()].filter((r) => r.kind === kind && r.basis === 'qualified' && r.status === 'scored');
    const want = new Map();
    for (const r of live) {
      const m = new Date(Date.parse(r.scored_at)).toISOString().slice(0, 7);
      const cur = want.get(m) ?? { month: m, scored: 0, hits: 0 };
      cur.scored += 1;
      if (r[hitField] === true) cur.hits += 1;
      want.set(m, cur);
    }
    const got = v[panel].byMonth;
    assert.deepEqual(
      got,
      [...want.values()].sort((a, b) => a.month.localeCompare(b.month)),
      panel,
    );
    assert.equal(
      got.reduce((n, m) => n + m.scored, 0),
      v[panel].scored,
      `${panel}: bars add up to the Scored tile`,
    );
    assert.equal(
      got.reduce((n, m) => n + m.hits, 0),
      v[panel].promisedMetOrWon[0],
      `${panel}: hits add up`,
    );
  }
  // the guaranteed panel's chart data table is exactly those counts
  const { guaranteed } = panels(render(pageOf(v)));
  const rows = [...guaranteed.matchAll(/<tr><th scope="row">([A-Z][a-z]{2} \d{4})<\/th><td>(\d+)<\/td><td>(\d+)<\/td><\/tr>/g)].map((m) => [
    m[1],
    +m[2],
    +m[3],
  ]);
  assert.deepEqual(
    rows.map(([, s, h]) => [s, h]),
    v.guaranteed.byMonth.map((m) => [m.scored, m.hits]),
  );
});

test('CSV: the header links the PR 6.3 export (a neutral button, never a kind colour)', () => {
  assert.equal(RECORD_CSV_HREF, '/api/export/track-record.csv');
  const html = render(pageOf(world().v));
  assert.match(html, /<a class="btn btn-neutral" href="\/api\/export\/track-record\.csv" data-field="record-csv">Download CSV<\/a>/);
});

test('how scoring works: a disclosure under the rows', () => {
  const html = render(pageOf(world().v));
  assert.match(html, /<details class="rec-how" id="how-scoring-works" data-field="how-scoring-works"><summary>How scoring works<\/summary>/);
  assert.ok(html.indexOf('how-scoring-works') > html.indexOf('data-field="record-rows"'));
});
