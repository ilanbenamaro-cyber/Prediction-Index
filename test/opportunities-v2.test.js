// test/opportunities-v2.test.js — PR 5.3 (the 10.6 home layout), hermetically:
//   1. DataTable: sort state in the URL (?sort=), header links, a stable sort that never ranks across kinds, the first
//      25 rows then "Show all N", the phone list layout's scoped rules; rendered: caption, scope="col", aria-sort;
//   2. Drawer (pure half): which widths are modal, where Tab goes in the trap, the opener selector, what goes inert;
//   3. the drawer renders the shared TradeTicket (components/ui/TradeTicket.tsx, PR 5.6; its text is tested there);
//   4. the home's new lines (headline tail, counts, statistical risk + bin-vs-price at 1 dp), the live pill and the
//      first-visit explainer state, the card sparkline series;
//   5. rendered at prod volume (20 edges, 130 signals): 25 rows + "Show all", no summed $ anywhere (D31), sorting
//      keeps guaranteed rows first, and the page's markup stays inside its weight budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import {
  parseSort,
  sortParam,
  nextSort,
  ariaSort,
  sortRows,
  pageRows,
  listModeAttrs,
  listModeStaticCss,
  LIST_MAX_COLS,
  DEFAULT_PAGE_ROWS,
  ALL_ROWS,
} from '../lib/data-table.mjs';
import { isModalWidth, trapNext, openerSelector, inertSiblings, DRAWER_SIDE_MIN_PX, MODAL_QUERY } from '../lib/drawer-focus.mjs';
import { statRiskLines, bestTail, countsLine, oppHref } from '../lib/opportunities-format.mjs';
import { countNew, recentAges, explainerState, shouldPoll, newPillText, EXPLAINER_DONE, POLL_MS } from '../lib/live-status.mjs';
import { sparkSeries, sparkSummary, SPARK_MAX_POINTS } from '../lib/opportunities-spark.mjs';
import { volumeHomeFixture, galleryDrawer } from './fixtures/gallery/index.mjs';
import { dollarFigures, summedFigures } from './helpers/dollar-sums.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { HomeView } = await import('../components/opportunities/HomeView.tsx');
const { TABLE_COLUMNS } = await import('../components/opportunities/Opportunities.tsx');
const { DataTable } = await import('../components/ui/DataTable.tsx');

// ── 1. DataTable ───────────────────────────────────────────────────────────────
const COLS = [{ key: 'value', sortable: true }, { key: 'days', sortable: true, firstDir: 'asc' }, { key: 'market' }];

test('DataTable sort: ?sort= parses to a sortable column only; the URL form round-trips', () => {
  assert.deepEqual(parseSort('-value', COLS), { key: 'value', dir: 'desc' });
  assert.deepEqual(parseSort('days', COLS), { key: 'days', dir: 'asc' });
  for (const bad of [undefined, '', 'market', '-market', 'nope', '--value', 'value;drop', 'VALUE', ['value'], 7])
    assert.equal(parseSort(bad, COLS), null, String(bad));
  assert.equal(sortParam({ key: 'value', dir: 'desc' }), '-value');
  assert.equal(sortParam({ key: 'days', dir: 'asc' }), 'days');
  assert.equal(sortParam(null), null);
  for (const s of ['-value', 'value', 'days', '-days']) assert.equal(sortParam(parseSort(s, COLS)), s);
});

test('DataTable sort: a header starts at its first direction, then flips; aria-sort only on the sorted column', () => {
  assert.deepEqual(nextSort(null, COLS[0]), { key: 'value', dir: 'desc' }); // money: biggest first
  assert.deepEqual(nextSort(null, COLS[1]), { key: 'days', dir: 'asc' }); // time: soonest first
  assert.deepEqual(nextSort({ key: 'value', dir: 'desc' }, COLS[0]), { key: 'value', dir: 'asc' });
  assert.deepEqual(nextSort({ key: 'value', dir: 'asc' }, COLS[0]), { key: 'value', dir: 'desc' });
  assert.deepEqual(nextSort({ key: 'value', dir: 'asc' }, COLS[1]), { key: 'days', dir: 'asc' });
  assert.equal(ariaSort({ key: 'value', dir: 'desc' }, 'value'), 'descending');
  assert.equal(ariaSort({ key: 'value', dir: 'asc' }, 'value'), 'ascending');
  assert.equal(ariaSort({ key: 'value', dir: 'asc' }, 'days'), undefined);
  assert.equal(ariaSort(null, 'value'), undefined);
});

test('DataTable sort: stable, within each group (never across kinds), missing values last both ways', () => {
  const it = (k, kind, v) => ({ k, kind, v });
  const items = [it('g1', 'g', 5), it('g2', 'g', 9), it('g3', 'g', null), it('s1', 's', 50), it('s2', 's', 1), it('s3', 's', 50)];
  const val = (x) => x.v;
  const kind = (x) => x.kind;
  assert.deepEqual(
    sortRows(items, null, val, kind).map((x) => x.k),
    ['g1', 'g2', 'g3', 's1', 's2', 's3'],
    'no sort = input order',
  );
  assert.deepEqual(
    sortRows(items, { key: 'v', dir: 'desc' }, val, kind).map((x) => x.k),
    ['g2', 'g1', 'g3', 's1', 's3', 's2'],
  );
  assert.deepEqual(
    sortRows(items, { key: 'v', dir: 'asc' }, val, kind).map((x) => x.k),
    ['g1', 'g2', 'g3', 's2', 's1', 's3'],
  );
  // a statistical signal worth 50 never moves above a guaranteed edge worth 5 (D31)
  const out = sortRows(items, { key: 'v', dir: 'desc' }, val, kind);
  assert.ok(out.findIndex((x) => x.kind === 's') > out.findLastIndex((x) => x.kind === 'g'));
  assert.notEqual(sortRows(items, null, val, kind), items, 'a copy, never the caller array');
});

test('DataTable paging: the first 25, then "Show all" (rows=all) shows every row', () => {
  const list = Array.from({ length: 116 }, (_, i) => i);
  assert.equal(DEFAULT_PAGE_ROWS, 25);
  assert.deepEqual(pageRows(list, undefined), { rows: list.slice(0, 25), total: 116, shown: 25, cut: true });
  assert.deepEqual(pageRows(list, ALL_ROWS), { rows: list, total: 116, shown: 116, cut: false });
  assert.deepEqual(pageRows(list.slice(0, 25), undefined).cut, false);
  assert.deepEqual(pageRows(list, 'nope').shown, 25);
});

test('DataTable phone layout: a data-l<n> attribute per column, read by the static DT-LIST rules in globals.css', () => {
  assert.deepEqual(listModeAttrs(['lead', 'title', 'value', 'hide', 'hide', 'action']), {
    'data-l1': 'lead',
    'data-l2': 'title',
    'data-l3': 'value',
    'data-l4': 'hide',
    'data-l5': 'hide',
    'data-l6': 'action',
  });
  assert.throws(() => listModeAttrs(['nope']), /unknown slot/);
  assert.throws(() => listModeAttrs(Array(LIST_MAX_COLS + 1).fill('hide')), /more than/);
  const css = listModeStaticCss();
  assert.match(css, /^@media \(max-width: 640px\) \{\n/);
  assert.match(css, /\.dt-wrap\[data-l4="hide"\] td:nth-child\(4\)/);
  assert.match(css, /\.dt-wrap\[data-l6="action"\] td:nth-child\(6\)[^{]*\{ grid-area:action;/);
  const g = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  const block = g.match(/\/\* DT-LIST:BEGIN[^\n]*\n[^\n]*\*\/\n([\s\S]*?)\n\/\* DT-LIST:END \*\//);
  assert.ok(block, 'globals.css has the DT-LIST block');
  assert.equal(block[1], css, 'globals.css holds exactly the generated rules');
});

test('DataTable renders a caption, scope="col" headers, sort links with aria-sort, and "Show all N"', () => {
  const html = renderToStaticMarkup(
    createElement(DataTable, {
      id: 't1',
      caption: 'Things',
      columns: [
        { key: 'name', label: 'Name', list: 'title' },
        { key: 'size', label: 'Size', align: 'right', sortable: true, firstDir: 'desc', list: 'value' },
        { key: 'go', label: 'Open', srLabel: true, list: 'action' },
      ],
      rows: [{ key: 'a', cells: ['A', '1', 'x'] }],
      sort: { key: 'size', dir: 'desc' },
      sortHref: (s) => `/x?sort=${sortParam(s)}`,
      total: 40,
      showAllHref: '/x?rows=all',
    }),
  );
  assert.match(html, /<caption class="dt-caption">Things<\/caption>/);
  assert.equal(html.match(/<th scope="col"/g).length, 3);
  assert.match(html, /<th scope="col" class="r is-sortable" aria-sort="descending"><a href="\/x\?sort=size" class="dt-sort">Size/);
  assert.match(html, /<span class="sr-only">Open<\/span>/);
  assert.match(html, /1 of 40 shown/);
  assert.match(html, /href="\/x\?rows=all" data-field="show-all">Show all 40</);
  assert.match(html, /<div class="dt-wrap" id="t1" data-l1="title" data-l2="value" data-l3="action">/);
  assert.doesNotMatch(html, /<style/, 'no inline style element (CSP, PR 5.9)');
});

test('the home keeps sort and "Show all" in the URL with its other params; filter changes drop "Show all"', () => {
  const sp = { type: 'statistical', sort: '-size' };
  assert.equal(oppHref(sp, { rows: ALL_ROWS }), '/?type=statistical&sort=-size&rows=all');
  assert.equal(oppHref(sp, { sort: 'days' }), '/?type=statistical&sort=days');
  assert.equal(oppHref({ ...sp, rows: 'all' }, { open: 'e:0123456789abcdef' }), '/?type=statistical&sort=-size&rows=all&open=e%3A0123456789abcdef');
  assert.equal(oppHref(sp, { open: undefined }, '/dev/gallery/opportunities'), '/dev/gallery/opportunities?type=statistical&sort=-size');
  assert.equal(oppHref({}, {}, '/dev/gallery/opportunities'), '/dev/gallery/opportunities');
  assert.deepEqual(
    TABLE_COLUMNS.filter((c) => c.sortable).map((c) => c.key),
    ['value', 'apr', 'pershare', 'size', 'days'],
  );
});

// ── 2. Drawer focus (pure) ─────────────────────────────────────────────────────
test('Drawer: modal below 860px (a sheet), a side panel from 860px', () => {
  assert.equal(DRAWER_SIDE_MIN_PX, 860);
  for (const w of [320, 375, 640, 859, 859.98]) assert.equal(isModalWidth(w), true, String(w));
  for (const w of [860, 1024, 1440]) assert.equal(isModalWidth(w), false, String(w));
  for (const w of [NaN, null, undefined, '375']) assert.equal(isModalWidth(w), false, String(w));
  assert.match(MODAL_QUERY, /^\(max-width: 859\.98px\)$/);
});

test('Drawer focus trap: Tab wraps last → first, Shift+Tab first → last, otherwise the browser moves focus', () => {
  assert.equal(trapNext(4, 5, false), 0);
  assert.equal(trapNext(0, 5, true), 4);
  assert.equal(trapNext(2, 5, false), null);
  assert.equal(trapNext(2, 5, true), null);
  assert.equal(trapNext(-1, 5, false), 0, 'from the heading (not a tab stop) Tab enters at the first control');
  assert.equal(trapNext(-1, 5, true), 4);
  assert.equal(trapNext(0, 1, false), 0);
  assert.equal(trapNext(0, 1, true), 0);
  assert.equal(trapNext(-1, 0, false), null, 'nothing focusable: the drawer keeps focus');
});

test('Drawer focus return: the opener is found again by its data-opens value (quotes stripped)', () => {
  assert.equal(openerSelector('e:0123456789abcdef'), '[data-opens="e:0123456789abcdef"]');
  assert.equal(openerSelector('row:c:0123456789abcdef'), '[data-opens="row:c:0123456789abcdef"]');
  assert.equal(openerSelector('x"]evil'), '[data-opens="x]evil"]');
});

test('Drawer inert: every sibling of every ancestor up to <body>, never the backdrop, scripts or the route announcer', () => {
  const el = (tagName, field = null) => ({ tagName, children: [], parentElement: null, getAttribute: (a) => (a === 'data-field' ? field : null) });
  const add = (p, ...cs) =>
    cs.forEach((c) => {
      c.parentElement = p;
      p.children.push(c);
    });
  const body = el('BODY');
  const app = el('DIV');
  const gal = el('DIV');
  const script = el('SCRIPT');
  const ann = el('NEXT-ROUTE-ANNOUNCER');
  add(body, app, gal, script, ann);
  const top = el('HEADER');
  const main = el('MAIN');
  const bottom = el('NAV');
  add(app, top, main, bottom);
  const layout = el('DIV');
  add(main, layout);
  const list = el('DIV');
  const backdrop = el('DIV', 'drawer-backdrop');
  const drawer = el('ASIDE');
  add(layout, list, backdrop, drawer);
  const got = inertSiblings(drawer, (n) => n.children);
  assert.deepEqual(new Set(got), new Set([list, top, bottom, gal]));
});

// ── 4. the home's lines, the live pill, the explainer, sparklines ──────────────
test('statistical risk line and bin-vs-price at 1 dp (VX P1-2), from stored fields only', () => {
  const it = { sizeUsd: 32458.76, valueUsd: 1361.91, legs: [{ side: 'NO', ask: 0.982 }], bin: { rate: 0.997, lo: 0.993, hi: 0.999 } };
  assert.deepEqual(statRiskLines(it), { risk: 'risk $32,458.76 to make ~$1,361.91 exp.', bin: 'resolved NO 99.7% (99.3–99.9) vs pay 98.2%' });
  assert.equal(statRiskLines({ ...it, bin: { rate: null } }).bin, null, 'no bin, no comparison (never a made-up rate)');
  assert.equal(
    statRiskLines({ ...it, bin: { rate: 0.0053, lo: 0.003, hi: 0.009 }, legs: [{ side: 'YES', ask: 0.004 }] }).bin,
    'resolved YES 0.53% (0.30–0.90) vs pay 0.40%',
  );
});

test('headline tail and counts line: never a total across kinds (D31)', () => {
  assert.equal(bestTail({ annualized: 0.061, aprText: '6.10%/yr', lockedUntil: '2027-01-14T00:00:00.000Z' }), '6.10%/yr · until ≥ Jan 14, 2027');
  assert.equal(bestTail({ annualized: null, aprText: '—', lockedUntil: null }), null);
  assert.equal(bestTail(null), null);
  assert.equal(countsLine({ guaranteed: 2, statistical: 9, exposures: 3 }), '2 guaranteed · 9 statistical (3 exposures)');
  assert.equal(countsLine({ guaranteed: 1, statistical: 1, exposures: 1 }), '1 guaranteed · 1 statistical (1 exposure)');
  assert.equal(countsLine({ guaranteed: 0, statistical: 0, exposures: 0 }), '0 guaranteed · 0 statistical');
});

test('"N new" pill: counts first-seen times after the page opened; the payload is minute ages from the last 6 hours', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  const iso = (minAgo) => new Date(now - minAgo * 60_000).toISOString();
  assert.deepEqual(recentAges([iso(30), iso(2), null, 'bad', iso(60 * 7), iso(0.5), iso(359)], now), [0, 2, 30, 359]);
  const opened = now / 1000 - 5 * 60; // the page opened 5 minutes ago
  const ages = recentAges([iso(1), iso(4), iso(10), iso(300)], now);
  assert.equal(
    countNew(
      ages.map((m) => now / 1000 - m * 60),
      opened,
    ),
    2,
  );
  assert.equal(countNew([], opened), 0);
  assert.equal(countNew([null, NaN], opened), 0);
  assert.equal(newPillText(0), null);
  assert.equal(newPillText(3), '3 new');
});

test('polling: only a visible tab, at most once per POLL_MS', () => {
  assert.equal(POLL_MS, 60_000);
  assert.equal(shouldPoll({ visible: true, lastMs: 0, nowMs: 60_000 }), true);
  assert.equal(shouldPoll({ visible: true, lastMs: 0, nowMs: 59_999 }), false);
  assert.equal(shouldPoll({ visible: false, lastMs: 0, nowMs: 600_000 }), false);
  assert.equal(shouldPoll({ visible: true, lastMs: NaN, nowMs: 600_000 }), false);
});

test('first-visit explainer: visits 1–3 (counted once per tab session), never after "Got it"', () => {
  assert.deepEqual(explainerState(null, false), { show: true, store: '1' });
  assert.deepEqual(explainerState('1', false), { show: true, store: '2' });
  assert.deepEqual(explainerState('2', false), { show: true, store: '3' });
  assert.deepEqual(explainerState('3', false), { show: false, store: null });
  assert.deepEqual(explainerState('2', true), { show: true, store: null }, 'a reload in the same session is the same visit');
  assert.deepEqual(explainerState(EXPLAINER_DONE, false), { show: false, store: null });
  assert.deepEqual(explainerState(EXPLAINER_DONE, true), { show: false, store: null });
  assert.deepEqual(explainerState('junk', false), { show: true, store: '1' });
});

test('card sparkline: logged net per share in time order plus the current row; nothing invented', () => {
  const pts = sparkSeries(
    [
      { at: '2026-12-19T10:00:00Z', nps: 0.02 },
      { at: '2026-12-19T09:00:00Z', nps: '0.01' },
      { at: 'bad', nps: 0.5 },
      { at: '2026-12-19T09:30:00Z', nps: null },
    ],
    { at: '2026-12-19T11:00:00Z', nps: 0.03 },
  );
  assert.deepEqual(pts, [
    { at: '2026-12-19T09:00:00.000Z', value: 0.01 },
    { at: '2026-12-19T10:00:00.000Z', value: 0.02 },
    { at: '2026-12-19T11:00:00.000Z', value: 0.03 },
  ]);
  assert.equal(sparkSummary('Net per share', pts), 'Net per share 3.0¢ now, from 1.0¢ on Dec 19, 09:00 UTC; low 1.0¢, high 3.0¢.');
  const many = Array.from({ length: 80 }, (_, i) => ({ at: new Date(Date.UTC(2026, 11, 19, 0, i)).toISOString(), nps: i / 1000 }));
  assert.equal(sparkSeries(many).length, SPARK_MAX_POINTS);
  assert.equal(sparkSeries(many).at(-1).value, 0.079, 'keeps the latest points');
});

// ── 5. rendered at prod volume ─────────────────────────────────────────────────
function renderVolume(sp = {}, extra = {}) {
  const now = Date.now();
  const { data, v, f } = volumeHomeFixture(now, sp);
  return renderToStaticMarkup(createElement(HomeView, { data, v, f, sp, nowMs: now, ...extra }));
}
const rowKinds = (html) => [...html.matchAll(/<tr><td><span class="kind-badge kind-badge-([gs])"/g)].map((m) => m[1]);

test('prod volume: the table shows the first 25 rows, guaranteed first, then "Show all N"', () => {
  const html = renderVolume();
  const kinds = rowKinds(html);
  assert.equal(kinds.length, 25);
  assert.equal(kinds.lastIndexOf('g') < kinds.indexOf('s'), true, 'every guaranteed row before every statistical one');
  assert.match(html, /data-field="show-all">Show all 116</);
  const all = renderVolume({ rows: 'all' });
  assert.equal(rowKinds(all).length, 116);
  assert.doesNotMatch(all, /data-field="show-all"/);
});

test('prod volume: sorting by size sorts within each kind and marks the header', () => {
  const html = renderVolume({ sort: '-size' });
  assert.match(html, /aria-sort="descending"><a href="\/\?sort=size" class="dt-sort">Size/);
  const kinds = rowKinds(html);
  assert.ok(kinds.lastIndexOf('g') < kinds.indexOf('s'));
  const sizes = [
    ...html.matchAll(
      /<tr><td><span class="kind-badge kind-badge-([gs])".*?<\/td><td>.*?<\/td><td class="opp-value-cell[^"]*">[^<]*<\/td><td>[^<]*<\/td><td>[^<]*<\/td><td>\$([\d,.]+)<\/td>/g,
    ),
  ].map((m) => [m[1], Number(m[2].replace(/,/g, ''))]);
  assert.equal(sizes.length, 25);
  for (const k of ['g', 's']) {
    const xs = sizes.filter(([kk]) => kk === k).map(([, x]) => x);
    assert.deepEqual(
      xs,
      [...xs].sort((a, b) => b - a),
      `${k} rows descending by size`,
    );
  }
});

// D31 "never a total", with the sum detector's own fixture rule (test/home-render.test.js): every money figure ends in
// "1.03", so no figure can be a sum of others by accident, while a real rendered total would still be caught. The
// prod-volume fixture has ~50 unrelated figures, where accidental subset sums are certain, so it is not used here.
const NOW = Date.now();
const fresh = new Date(NOW - 20_000).toISOString();
const rawEdge = (c, o) => ({
  id: c.repeat(16),
  family: 'threshold',
  eventId: `ev-${c}`,
  eventSlug: `event-${c}`,
  eventTitle: `Event ${c.toUpperCase()}`,
  legs: [
    { marketId: `${c}1`, token: 't1', side: 'YES', question: `Leg one of ${c}?`, slug: `${c}-1` },
    { marketId: `${c}2`, token: 't2', side: 'NO', question: `Leg two of ${c}?`, slug: `${c}-2` },
  ],
  booksUsed: [[{ price: 0.503, size: 100 }], [{ price: 0.471, size: 100 }]],
  payout: 1,
  shares: 100,
  tradable: true,
  reason: null,
  computedAt: fresh,
  ...o,
});
const EDGES = [
  rawEdge('a', { net: 31.03, netPerShare: 0.3103, perShareCost: 0.6103, annualized: 0.2, daysToResolution: 40 }),
  rawEdge('b', { net: 11.03, netPerShare: 0.1103, perShareCost: 0.8103, annualized: 0.061, daysToResolution: 40 }),
];
const SIGS = [4, 5, 6].map((i) => ({
  id: String.fromCharCode(100 + i).repeat(16),
  marketId: `m${i}`,
  question: `Will thing ${i} happen?`,
  eventSlug: `cal-${i}`,
  eventTitle: `Cal ${i}`,
  slug: `cal-${i}`,
  side: 'NO',
  ask: 0.913,
  bin: { n: 1840, rate: 0.03, lo: 0.02, hi: 0.04 },
  binKey: 'crypto|9|H1',
  binsVersion: 'bv',
  evPerShare: (10 * i + 1.03) / 1000,
  shares: 1000,
  perShareCost: (9 - i) / 10 + 0.00103,
  daysToEnd: 2,
  tradable: true,
  reason: null,
  edgeAtBound: 0.01,
  computedAt: fresh,
}));

test('no rendered $ figure is a sum of others (D31): sorted, all rows, and with a signal open in the drawer', async () => {
  const { buildOpportunities, parseOppParams } = await import('../lib/opportunities-format.mjs');
  const { edgeListRowFromCurrent } = await import('../lib/opportunities-list-read.mjs');
  const edgeRows = EDGES.map((edge) => edgeListRowFromCurrent({ id: edge.id, first_seen_at: fresh, edge }));
  const calRows = SIGS.map((signal) => ({ first_seen_at: fresh, signal }));
  const render = (sp, drawer = null) => {
    const f = parseOppParams(sp);
    const v = buildOpportunities({ edgeRows, calRows, filters: f, nowMs: NOW });
    return renderToStaticMarkup(createElement(HomeView, { data: { bins: null }, v, f, sp, drawer, nowMs: NOW }));
  };
  const cases = [
    [{ sort: '-size' }, null],
    [{ sort: 'days', rows: 'all' }, null],
    // (a guaranteed drawer is not summed-checked: its maths line is a sum by design, payout − cost − fees = net)
    [{ open: `c:${SIGS[0].id}` }, { kind: 'statistical', signal: SIGS[0], events: [], gaps: 0, absentScans: 0 }],
  ];
  for (const [sp, drawer] of cases) {
    const html = render(sp, drawer);
    if (drawer) assert.match(html, /data-field="ticket-capital"/, 'the ticket rendered');
    const figs = dollarFigures(html);
    assert.ok(figs.length >= 8, `figures rendered for ${JSON.stringify(sp)}`);
    assert.deepEqual(summedFigures(figs), [], `summed figure in ${JSON.stringify(sp)}: ${figs}`);
  }
});

test('prod volume: the drawer opens for either kind as a labelled dialog with the trade ticket', () => {
  const now = Date.now();
  const { v } = volumeHomeFixture(now, {});
  for (const it of [v.guaranteedCards[0], v.statisticalCards[0]]) {
    const html = renderVolume({ open: it.key }, { drawer: galleryDrawer(now, it.key) });
    assert.match(html, /<aside class="drawer" role="dialog" aria-labelledby="drawer-title" tabindex="-1" data-field="drawer">/);
    assert.match(html, /<h2 class="drawer-title" id="drawer-title" tabindex="-1">/);
    assert.match(html, /data-field="trade-ticket"/);
    assert.match(html, /<li data-field="buy-line">Buy [\d,.]+ (YES|NO) /);
    assert.match(html, /data-field="ticket-capital"/);
    assert.match(html, /data-field="ticket-worst"/);
    assert.match(html, /data-field="fee-line"/);
  }
});

test('prod volume: the home markup stays inside its weight budget (HTML of / ≤ 90 KB with the flight payload)', () => {
  // The served page is this markup plus Next's flight payload (≈ the same again) plus the shell. Measured on the
  // gallery's prod-volume page in PR 5.3: 89 KB served, from 447 KB. This guard keeps the markup half honest.
  const bytes = Buffer.byteLength(renderVolume());
  assert.ok(bytes < 36_000, `home markup at prod volume is ${bytes} bytes (32 KB in PR 5.3)`);
});

test('statistical cards carry the risk line and the 1-dp comparison; guaranteed cards the sparkline when points exist', () => {
  const now = Date.now();
  const { data, v, f } = volumeHomeFixture(now, {});
  const spark = Object.fromEntries(v.guaranteedCards.map((it) => [it.id, [{ at: new Date(now - 3_600_000).toISOString(), nps: it.perShare * 0.8 }]]));
  const html = renderToStaticMarkup(createElement(HomeView, { data, v, f, sp: {}, nowMs: now, spark }));
  assert.equal(html.match(/data-field="risk-line">risk \$[\d,.]+ to make ~\$[\d,.]+ exp\.</g)?.length, 3);
  assert.equal(html.match(/data-field="bin-line">resolved (NO|YES) \d+\.\d% \(\d+\.\d–\d+\.\d\) vs pay \d+\.\d%</g)?.length, 3);
  assert.equal(html.match(/data-chart="sparkline" data-status="ok"/g)?.length, 3, 'one per guaranteed card');
  assert.equal(html.match(/data-chart="sparkline"/g)?.length, 3, 'none on statistical cards');
  assert.match(html, /class="opp-value num is-exp tone-s">\+\$[\d,.]+<span class="opp-value-note">exp\.<\/span>/);
});
