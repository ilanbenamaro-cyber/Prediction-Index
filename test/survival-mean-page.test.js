// test/survival-mean-page.test.js — PR 1.8 (methodology 1.17.0) tail-mass rule on the market page: a generic ladder
// whose open tail holds > 20% of the probability publishes no mean, and the page says why — no "NaN", no "$0",
// no mean range, no broken chart. Live Ink FDV book captured 2026-12-18 (test/fixtures/router-live-2026-12.json),
// rendered hermetically through scripts/dev/tsx-hooks.mjs + react-dom/server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { computeMarketRecord } from '../lib/compute.mjs';
import { deriveChartSeries } from '../lib/market-history.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { MarketDetailView } = await import('../components/zones/MarketDetailView.tsx');

const FX = JSON.parse(readFileSync(new URL('./fixtures/router-live-2026-12.json', import.meta.url), 'utf8'));
const INK = 'ink-fdv-above-one-day-after-launch';

async function compute(slug) {
  const { mid, book, last } = FX.clob[slug];
  const orig = globalThis.fetch;
  const warn = console.warn;
  console.warn = () => {};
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
    return (await computeMarketRecord({ id: slug, prior: null })).record;
  } finally {
    globalThis.fetch = orig;
    console.warn = warn;
  }
}

const render = (record, hist) =>
  renderToStaticMarkup(
    createElement(MarketDetailView, {
      record,
      envelope: { lifecycle_state: 'OPEN' },
      hist,
      deltas: [],
      movers: { up: [], down: [] },
      narrativeBits: {},
    }),
  );

test('mean-less Ink page: the mean cell says why, nothing reads NaN / $0 / a tail range', async () => {
  const rec = await compute(INK);
  assert.equal(rec.snapshot.derived.implied_mean, null);
  const hist = {
    velocity: { status: 'collecting', days_have: 0, days_needed: 7, kind: 'threshold_ladder' },
    dispersion: { status: 'collecting', days_have: 0, days_needed: 7 },
    points: [],
    kind: 'threshold_ladder',
    series: null,
    backfillStatus: 'done',
  };
  const html = render(rec, hist);
  const meanCell = html.match(/data-field="mean">([^<]*)</)[1];
  assert.equal(meanCell, 'n/a');
  const band = html.match(/data-field="mean-band">([^<]*)</)[1];
  assert.equal(band, 'can&#x27;t estimate a mean: 99% of the market&#x27;s probability is below $0.1B');
  assert.match(html, /data-field="median">&lt; \$0\.1B</);
  assert.doesNotMatch(html, /range \$[^<]*· tail/); // no mean range
  for (const bad of ['NaN', '$0.00', 'undefined', 'Infinity']) {
    const i = html.indexOf(bad);
    assert.ok(i < 0, `page contains ${bad}: …${html.slice(Math.max(0, i - 200), i + 60)}`);
  }
});

test('history chart: rows whose mean is null draw no mean line (median / probability lines only)', async () => {
  const rec = await compute(INK);
  const row = (date) => ({ snapshot_date: date, kind: 'threshold_ladder', implied_median: null, implied_mean: null, confidence_tier: 'low', record: rec });
  const series = deriveChartSeries([row('2026-12-17'), row('2026-12-18')]);
  assert.ok(series && series.probLines.length > 0);
  assert.ok(!series.valueLines.some((l) => l.key === 'mean'));
});
