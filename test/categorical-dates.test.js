// test/categorical-dates.test.js — PR 1.8 UI: an unproven date ladder reads as separate dated markets in date order
// (lib/categorical-dates.mjs, rendered by components/zones/CategoricalDetailView.tsx), and search badges use the
// compute router. Hermetic: the TSX renders through scripts/dev/tsx-hooks.mjs + react-dom/server, fetch is stubbed
// with the live boards captured 2026-12-18 (test/fixtures/router-live-2026-12.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isUnprovenDateLadder, dateOrdered, outcomeDateKey, UNPROVEN_DATES_NOTICE } from '../lib/categorical-dates.mjs';
import { computeMarketRecord } from '../lib/compute.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { CategoricalDetailView } = await import('../components/zones/CategoricalDetailView.tsx');
const { GET: searchGET } = await import('../app/api/search/route.ts');

const FX = JSON.parse(readFileSync(new URL('./fixtures/router-live-2026-12.json', import.meta.url), 'utf8'));
const SATOSHI = 'will-satoshi-move-any-bitcoin-in-2026';
const BTC = 'when-will-bitcoin-hit-150k';

async function withNet(slug, fn) {
  const { mid, book, last } = FX.clob[slug];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    let body;
    if (u.startsWith('https://gamma-api.polymarket.com/events')) body = [FX.events[slug]];
    else if (u.endsWith('/midpoints')) body = mid;
    else if (u.endsWith('/prices')) body = book;
    else if (u.includes('/last-trade-price')) body = last[new URL(u).searchParams.get('token_id')] ?? { price: null };
    else throw new Error(`unexpected fetch ${u}`);
    return { ok: true, status: 200, statusText: 'OK', json: async () => body };
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
}
const render = (record) => renderToStaticMarkup(createElement(CategoricalDetailView, { record, envelope: { lifecycle_state: 'OPEN' } }));
const order = (html, labels) => labels.map((l) => html.indexOf(l));

test('outcomeDateKey: question deadline, else the label as a date, yearless dates take the leg end date', () => {
  assert.equal(outcomeDateKey({ label: 'December 31, 2026', deadline: null }), 20261231);
  assert.equal(outcomeDateKey({ label: 'x', deadline: 20270630 }), 20270630);
  assert.equal(outcomeDateKey({ label: 'September 30', deadline: 930, leg_end_date: '2025-10-01T04:00:00Z' }), 20251001);
  assert.equal(outcomeDateKey({ label: '3 (75 bps)' }), null);
});

test('isUnprovenDateLadder: guarded boards whose every outcome is dated (>= 2 dates); never exclusive or single-priced', () => {
  const dated = [{ label: 'June 30, 2027' }, { label: 'December 31, 2026' }];
  assert.equal(isUnprovenDateLadder('non_exclusive', dated), true);
  assert.equal(isUnprovenDateLadder('nested_deadline', dated), true);
  assert.equal(isUnprovenDateLadder('exclusive', dated), false);
  assert.equal(isUnprovenDateLadder('insufficient_outcomes', dated), false);
  assert.equal(isUnprovenDateLadder('non_exclusive', [{ label: 'Brazil' }, { label: 'December 31, 2026' }]), false);
  assert.equal(isUnprovenDateLadder('non_exclusive', [{ label: 'June 30, 2027' }, { label: 'June 30, 2027' }]), false);
  assert.deepEqual(
    dateOrdered(dated).map((o) => o.label),
    ['December 31, 2026', 'June 30, 2027'],
  );
});

test('Satoshi (live): bars and table in date order, the unproven-dates notice, no "incoherent" sum text', async () => {
  const { record } = await withNet(SATOSHI, () => computeMarketRecord({ id: SATOSHI, prior: null }));
  const d = record.snapshot.derived;
  assert.equal(d.kind, 'categorical');
  assert.equal(d.exclusivity.verdict, 'non_exclusive'); // the core record is unchanged: raw, guarded
  const html = render(record);
  assert.ok(html.includes(UNPROVEN_DATES_NOTICE.replace('’', '&#x27;')) || html.includes(UNPROVEN_DATES_NOTICE), 'notice shown');
  assert.ok(html.includes('Separate dated markets'));
  assert.ok(!html.includes('not mutually exclusive (raw sum'), 'no raw-sum incoherence notice');
  assert.ok(!html.includes('No single-winner distribution'));
  // the table lists rows in date order (labels are the leg dates)
  const table = html.slice(html.indexOf('data-field="categorical-table"'));
  const pos = order(table, ['December 31, 2026', 'June 30, 2027', 'December 31, 2027']);
  assert.ok(
    pos.every((p) => p > 0),
    JSON.stringify(pos),
  );
  assert.ok(pos[0] < pos[1] && pos[1] < pos[2], `date order ${JSON.stringify(pos)}`);
});

test('a guarded board without dates keeps the independent-outcomes notice (control)', () => {
  const record = {
    methodology_version: '1.17.0',
    snapshot: {
      fetched_at: '2026-12-18T00:00:00Z',
      raw_inputs: [],
      source: {},
      derived: {
        kind: 'categorical',
        total_volume: 0,
        confidence: {},
        freshness: {},
        narrative: '',
        exclusivity: { verdict: 'non_exclusive', basis: { filtered_sum: 2.1 } },
        outcomes: [
          { label: 'Brazil', raw_probability: 0.9, volume: 1 },
          { label: 'Japan', raw_probability: 0.4, volume: 1 },
        ],
      },
    },
  };
  const html = render(record);
  assert.ok(html.includes('INDEPENDENT OUTCOMES'));
  assert.ok(!html.includes('DATES NOT PROVEN'));
  assert.ok(html.indexOf('Brazil') < html.indexOf('Japan')); // price order, unchanged
});

test('BTC $150k (live): the categorical page reads as dated markets in date order', async () => {
  const { record } = await withNet(BTC, () => computeMarketRecord({ id: BTC, prior: null }));
  const html = render(record);
  assert.ok(html.includes('DATES NOT PROVEN'));
  const labels = record.snapshot.derived.outcomes.map((o) => o.label);
  const table = html.slice(html.indexOf('data-field="categorical-table"'));
  const pos = labels.map((l) => table.indexOf(`>${l}<`));
  assert.ok(
    pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])),
    `core order is date order: ${JSON.stringify(labels)}`,
  );
});

test('search badges use the compute router: Noble → deadline_cdf, BTC $150k → categorical, Ink → survival, Jensen → unsupported', async () => {
  const slugs = [
    'will-noble-launch-a-token-by',
    BTC,
    'ink-fdv-above-one-day-after-launch',
    'jensen-huang-resigned-or-removed-and-nvidia-market-cap-above-4t-end-of-2026',
  ];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^https:\/\/gamma-api\.polymarket\.com\/public-search\?/);
    return { ok: true, status: 200, json: async () => ({ events: slugs.map((s) => ({ ...FX.events[s], closed: false, active: true })) }) };
  };
  let body;
  try {
    body = await (await searchGET(new Request('http://localhost/api/search?q=test'))).json();
  } finally {
    globalThis.fetch = orig;
  }
  assert.deepEqual(
    body.results.map((r) => [r.slug, r.type]),
    [
      ['will-noble-launch-a-token-by', 'deadline_cdf'],
      [BTC, 'categorical'],
      ['ink-fdv-above-one-day-after-launch', 'survival'],
      ['jensen-huang-resigned-or-removed-and-nvidia-market-cap-above-4t-end-of-2026', 'unsupported'],
    ],
  );
});
