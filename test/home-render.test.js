// test/home-render.test.js — the Opportunities home page rendered hermetically (components/opportunities/HomeView.tsx
// through scripts/dev/tsx-hooks.mjs + react-dom/server) with fixtures: the hurdle control and chips (R7), lock-up
// dates, the dust count, exposure groups (PR 4.4, DQ P1-4), and D31's "never a total": no rendered $ figure equals
// a sum of two or more other rendered $ figures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildOpportunities, parseOppParams } from '../lib/opportunities-format.mjs';
import { edgeListRowFromCurrent } from '../lib/opportunities-list-read.mjs';
import { dollarFigures, summedFigures } from './helpers/dollar-sums.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { HomeView } = await import('../components/opportunities/HomeView.tsx');

const NOW = Date.now(); // LiveQuote reads the wall clock: keep the fixtures fresh against it
const fresh = new Date(NOW - 20_000).toISOString();
const hex = (c) => c.repeat(16);
const edgeRow = (c, o = {}) =>
  edgeListRowFromCurrent({
    id: hex(c),
    first_seen_at: new Date(NOW - 2 * 3_600_000).toISOString(),
    edge: {
      id: hex(c),
      family: 'threshold',
      eventId: `ev-${c}`,
      eventSlug: `event-${c}`,
      eventTitle: `Event ${c.toUpperCase()}`,
      legs: [
        { marketId: `${c}1`, token: 't1', side: 'YES', question: `Leg one of ${c}?`, slug: `${c}-1` },
        { marketId: `${c}2`, token: 't2', side: 'NO', question: `Leg two of ${c}?`, slug: `${c}-2` },
      ],
      booksUsed: [[{ price: 0.503, size: 100 }], [{ price: 0.471, size: 100 }]],
      shares: 100,
      perShareCost: 0.974,
      net: 1,
      netPerShare: 0.01,
      annualized: 0.2,
      daysToResolution: 30,
      tradable: true,
      reason: null,
      computedAt: fresh,
      ...o,
    },
  });
const calRow = (c, o = {}) => ({
  first_seen_at: fresh,
  signal: {
    id: hex(c),
    marketId: `mc-${c}`,
    question: `Will thing ${c} happen?`,
    eventSlug: `cal-event-${c}`,
    eventTitle: `Cal event ${c}`,
    slug: `cal-${c}`,
    side: 'NO',
    ask: 0.913,
    bin: { n: 1840, rate: 0.03, lo: 0.02, hi: 0.04 },
    binKey: 'crypto|9|H1',
    binsVersion: 'bv',
    evPerShare: 0.0313,
    shares: 211,
    perShareCost: 0.917,
    daysToEnd: 2,
    tradable: true,
    reason: null,
    computedAt: fresh,
    ...o,
  },
});

// Every money figure the fixtures produce ends in "1.03" (≡ 103 cents mod $10). A sum of k ≥ 2 such figures is
// ≡ 103·k (mod 1000 cents), which equals 103 only when k ≡ 1 (mod 1000), and adding the page's static "$1"/"$5"
// never lands back on it either: no figure can be a sum of others BY ACCIDENT, while a real rendered total (a sum
// of rendered figures) is still caught. Shares are 100 (edges) or 1000 (signals) so the products are exact.
const EDGE_ROWS = [
  edgeRow('a', { net: 31.03, netPerShare: 0.3103, shares: 100, perShareCost: 0.9103, annualized: 0.0098, daysToResolution: 379 }),
  edgeRow('b', { net: 11.03, netPerShare: 0.1103, shares: 100, perShareCost: 0.8103, annualized: 0.061, daysToResolution: 40 }),
  edgeRow('c', { net: -1.03, netPerShare: -0.0103, annualized: -0.046, shares: 100, perShareCost: 0.7103, tradable: false, reason: 'net_not_positive' }),
  edgeRow('d', { net: -11.03, netPerShare: -0.1103, annualized: -0.0075, shares: 100, perShareCost: 0.6103, tradable: false, reason: 'net_not_positive' }),
];
const calFig = (i) => ({ shares: 1000, evPerShare: (10 * i + 1.03) / 1000, perShareCost: (9 - (i % 9)) / 10 + 0.01103 - 0.01 });
const CAL_ROWS = [calRow('e', calFig(4)), calRow('f', calFig(5))];

// 12 crypto signals resolving within 3 days across 4 events (one driver) + 1 sports signal
const MANY_CAL = [
  ...Array.from({ length: 12 }, (_, i) =>
    calRow(String.fromCharCode(103 + i), { eventSlug: `crypto-ev-${i % 4}`, eventTitle: `Crypto event ${i % 4}`, ...calFig(6 + i) }),
  ),
  calRow('t', { binKey: 'sports|2|H1', eventSlug: 'nba-x', eventTitle: 'NBA X', ...calFig(18) }),
];

function render(sp = {}, calRows = CAL_ROWS) {
  const f = parseOppParams(sp);
  const v = buildOpportunities({ edgeRows: EDGE_ROWS, calRows, filters: f, nowMs: NOW });
  const data = { bins: { live: 3, collecting: 40, unconfirmed: 7 } };
  return renderToStaticMarkup(createElement(HomeView, { data, v, f, sp }));
}
const headlineOf = (html) => html.match(/data-field="headline">(.*?)<\/h1>/)[1];

test('the sum detector finds a total and ignores unrelated figures', () => {
  assert.deepEqual(dollarFigures('<b>$1,031.07</b> and -$0.37, &lt;$0.01, $100M, $5'), [103107, 37, 500]);
  assert.deepEqual(summedFigures([3107, 239, 3346]), [3346]);
  assert.deepEqual(summedFigures([3107, 239, 3107]), []); // a repeated figure is not a sum
  assert.deepEqual(summedFigures([3107, 239, 3346, 3346]), [3346]);
  assert.deepEqual(summedFigures([100, 100, 200]), []); // one row shown twice is one item
});

test('home: hurdle headline, neutral below-hurdle chip, annualized and lock-up on cards, hurdle links, dust count', () => {
  const html = render({});
  assert.match(headlineOf(html), /\+\$11\.03/); // the 6.1 %/yr edge, not the 0.98 %/yr $31.03 one
  assert.match(html, /class="state-chip" data-field="below-hurdle" data-state="hurdle">.*?<span class="state-chip-text">below hurdle</);
  assert.doesNotMatch(html, /class="[^"]*tone-[gsr][^"]*" data-field="below-hurdle"/); // neutral, never kind-coloured
  assert.match(html, /data-field="annualized">0\.98%\/yr</);
  assert.match(html, /data-field="annualized">6\.10%\/yr</);
  assert.match(html, /locked until ≥ [A-Z][a-z]{2} \d{1,2}, \d{4} \(resolution can be later\)/);
  assert.match(html, /data-field="hurdle"/);
  assert.match(html, /your hurdle/);
  for (const p of ['0', '2', '8']) assert.match(html, new RegExp(`href="/\\?hurdle=${p}"`));
  assert.match(html, /href="\/" class="chip is-on" aria-current="true">4%\/yr</); // the default is the bare URL
  assert.match(html, /data-field="dust-count">2 dust hidden/);
  assert.doesNotMatch(html, /[-−]\$1\.03/); // dust rows are hidden by default
  const zero = render({ hurdle: '0' });
  assert.match(headlineOf(zero), /\+\$31\.03/);
  assert.doesNotMatch(zero, /below hurdle/);
  assert.match(headlineOf(render({ hurdle: '8' })), /Nothing above your 8%\/yr hurdle/);
  const dust = render({ dust: '1' });
  assert.match(dust, /[-−]\$1\.03/);
  assert.doesNotMatch(dust, /tone-g[^"]*"[^>]*>[-−]\$/); // a negative net is never green
  assert.match(dust, /class="state-chip" data-field="dust" data-state="dust">.*?<span class="state-chip-text">dust: fees exceed the edge</);
  assert.match(dust, /data-field="dust-count">2 dust shown/);
});

test('home: no rendered $ figure is a sum of other rendered $ figures (D31: never a total)', () => {
  for (const sp of [{}, { hurdle: '0' }, { dust: '1', all: '1', small: '1' }, { type: 'statistical' }]) {
    const figs = dollarFigures(render(sp));
    assert.ok(figs.length >= 4, `figures rendered for ${JSON.stringify(sp)}`);
    assert.deepEqual(summedFigures(figs), [], `summed figure in ${JSON.stringify(sp)}: ${figs}`);
  }
});

test('home: statistical signals grouped by driver and event, expandable without JS, counts only', () => {
  const html = render({}, MANY_CAL);
  assert.match(html, /<details class="opp-group"[^>]*><summary>.*?12 signals ≈ 1 exposure \(crypto, ≤ 3 days to end\).*?4 events/);
  assert.match(html, /1 signal ≈ 1 exposure \(sports, ≤ 3 days to end\)/);
  assert.match(html, /data-field="exposure-summary"> · 13 signals listed ≈ 2 exposures/);
  assert.match(html, /data-field="exposure">1 of 12 signals ≈ 1 exposure \(crypto, ≤ 3 days to end\)</);
  // PR 5.3: an opened group names its first three events with their counts, then how many more
  assert.match(
    html,
    /<p class="opp-group-events">Crypto event \d · 3 signals; Crypto event \d · 3 signals; Crypto event \d · 3 signals; and 1 more event<\/p>/,
  );
  // a group's summary line carries no money at all
  for (const m of html.matchAll(/<summary>(.*?)<\/summary>/g)) assert.doesNotMatch(m[1], /\$/);
  // guaranteed edges are not in a group
  assert.doesNotMatch(html.match(/data-field="exposure-groups">.*$/s)[0], /opp-badge is-g/);
  // the check has teeth on this page: a group total (all 12 crypto EVs) slipped into a summary would be caught
  const total = MANY_CAL.slice(0, 12).reduce((a, r) => a + Math.round(r.signal.evPerShare * r.signal.shares * 100), 0);
  const leaked = html.replace('</summary>', ` · $${(total / 100).toFixed(2)}</summary>`);
  assert.ok(summedFigures(dollarFigures(leaked)).includes(total));
  for (const sp of [{}, { all: '1', small: '1' }, { type: 'statistical' }]) {
    const figs = dollarFigures(render(sp, MANY_CAL));
    assert.ok(figs.length >= 20, `figures rendered for ${JSON.stringify(sp)}`);
    assert.deepEqual(summedFigures(figs), [], `summed figure in ${JSON.stringify(sp)}: ${figs}`);
  }
});
