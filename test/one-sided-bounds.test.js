// test/one-sided-bounds.test.js — PR 1.10 (ruling R8, methodology 1.19.0, schema 2.4.0): a lone bid or ask is a
// bound, not a midpoint. Live boards captured 2026-12-18 (test/fixtures/one-sided-live-2026-12.json, gotcha 12):
// "How many Fed rate cuts in 2026?" (11 of 13 legs priced from a lone ask) and the 2028 Democratic nominee board
// (18 of 61 priced legs one-sided). Synthetic cases are marked DERIVED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { computeMarketRecord } from '../lib/compute.mjs';
import { hashRawInputs } from '../core/fetch.js';
import { boundOnlySignal, isBoundSource, boundSide } from '../core/confidence.js';
import { buildSnapshotRecord, attachAnalytics, attachNarrative } from '../core/snapshot.js';
import { defaultConfigForLadder } from '../core/market-config.js';
import { buildTiming } from '../core/timing/curve.js';
import { validateRecord } from '../core/validate.js';
import { boundText, centsText } from '../lib/bounds-format.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { CategoricalDetailView } = await import('../components/zones/CategoricalDetailView.tsx');

const FX = JSON.parse(readFileSync(new URL('./fixtures/one-sided-live-2026-12.json', import.meta.url), 'utf8'));
const FED = 'how-many-fed-rate-cuts-in-2026';
const DEM = 'democratic-presidential-nominee-2028';
// raw_sha256 of the same books computed by the pre-R8 code (methodology 1.18.0): R8 never touches raw_inputs (D2)
const PRE_R8_SHA = {
  [FED]: '91be80cac5a7f19bffe6c21ba2b48f0a9f99348708184e7bd67d0c829aa8e683',
  [DEM]: '4e27c48f9e686611f3e3a39021a00efbc86e4fb84ef3a64df515395a85e99c28',
};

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

test('helpers: bound sources, sides, the reliability cap and the display text', () => {
  assert.equal(isBoundSource('best_ask'), true);
  assert.equal(isBoundSource('best_bid'), true);
  assert.equal(isBoundSource('clob_midpoint'), false);
  assert.equal(isBoundSource(undefined), false); // the frozen SpaceX replay carries no midpoint_source
  assert.equal(boundSide('best_ask'), 'upper');
  assert.equal(boundSide('best_bid'), 'lower');
  const rows = (srcs) => srcs.map((midpoint_source) => ({ midpoint_source }));
  assert.equal(boundOnlySignal(rows(['clob_midpoint', 'bid_ask_mean'])), null);
  assert.equal(boundOnlySignal(rows(['best_ask', 'clob_midpoint', 'clob_midpoint', 'clob_midpoint'])).tier, 'medium');
  assert.equal(boundOnlySignal(rows(['best_ask', 'best_ask', 'clob_midpoint', 'clob_midpoint'])).tier, 'medium'); // exactly half
  assert.equal(boundOnlySignal(rows(['best_ask', 'best_ask', 'best_bid', 'clob_midpoint'])).tier, 'low');
  assert.equal(boundText('upper', 0.001), '≤ 0.1¢');
  assert.equal(boundText('lower', 0.4), '≥ 40¢');
  assert.equal(boundText(null, 0.4), null);
  assert.equal(centsText(0.025), '2.5¢');
});

test('Fed cuts (live): 11 of 13 legs flagged, no de-vig weight, reliability LOW (never HIGH)', async () => {
  const rec = await compute(FED);
  validateRecord(rec);
  const d = rec.snapshot.derived;
  const bound = d.outcomes.filter((o) => o.bound_only);
  assert.equal(bound.length, 11);
  assert.equal(d.outcomes.length, 13);
  assert.ok(bound.every((o) => o.probability === null && o.bound_only === 'upper'));
  const point = d.outcomes.filter((o) => !o.bound_only);
  const sum = point.reduce((a, o) => a + o.probability, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `point legs de-vig to 1 (${sum})`);
  assert.equal(d.dominant_outcome, point.sort((a, b) => b.probability - a.probability)[0].label);
  assert.notEqual(d.confidence.reliability.tier, 'high');
  assert.equal(d.confidence.reliability.tier, 'low');
  assert.ok(d.confidence.reliability.reasons.includes('11 of 13 legs quoted on one side of the book only (bounds, not midpoints)'));
});

test('Dem nominee (live): 18 of 61 priced legs flagged, reliability not HIGH', async () => {
  const d = (await compute(DEM)).snapshot.derived;
  assert.notEqual(d.confidence.reliability.tier, 'high');
  assert.ok(d.confidence.reliability.reasons.includes('18 of 61 legs quoted on one side of the book only (bounds, not midpoints)'));
  assert.equal(d.outcomes.filter((o) => o.bound_only).length, 18);
});

test('raw_inputs are byte-identical for the same book (hash pinned from the pre-R8 code)', async () => {
  for (const slug of [FED, DEM]) {
    const rec = await compute(slug);
    assert.equal(rec.snapshot.source.raw_sha256, PRE_R8_SHA[slug], slug);
    assert.equal(hashRawInputs(rec.snapshot.raw_inputs), PRE_R8_SHA[slug], slug);
    assert.ok(
      rec.snapshot.raw_inputs.every((r) => !('bound_only' in r)),
      'no new key in raw_inputs',
    );
  }
});

test('survival (DERIVED book): a lone-ask rung stays out of the PAVA curve, is listed in bound_only, caps reliability', () => {
  const ri = (threshold, midpoint, src, bid, ask) => ({
    token_id: `t${threshold}`,
    threshold,
    midpoint,
    best_bid: bid,
    best_ask: ask,
    volume: 100,
    midpoint_source: src,
  });
  const raw_inputs = [
    ri(1, '0.9', 'clob_midpoint', '0.89', '0.91'),
    ri(2, '0.6', 'clob_midpoint', '0.59', '0.61'),
    ri(3, '0.7', 'best_ask', null, '0.7'),
    ri(4, '0.2', 'clob_midpoint', '0.19', '0.21'),
  ];
  const live = {
    fetched_at: '2026-12-18T00:00:00.000Z',
    endpoints: [],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    markets: raw_inputs.map((r) => ({ label: `>$${r.threshold}`, threshold: r.threshold, prob: Number(r.midpoint), volume: 100 })),
    bound_only: [{ threshold: 3, label: '>$3', bound: 'upper', value: 0.7 }],
  };
  const cfg = defaultConfigForLadder([1, 2, 3, 4], { id: 'x' });
  const rec = buildSnapshotRecord(live, '1.19.0', null, cfg, null);
  attachAnalytics(rec, { priors: {}, config: cfg });
  rec.assumptions_version = null;
  attachNarrative(rec, { config: cfg });
  validateRecord(rec);
  const d = rec.snapshot.derived;
  assert.deepEqual(
    d.markets.map((m) => m.threshold),
    [1, 2, 4],
  );
  assert.equal(d.adjustment.monotonicity_violations, 0); // the 0.7 lone ask above 0.6 would have forced a pool
  assert.deepEqual(d.bound_only, live.bound_only);
  assert.equal(d.confidence.reliability.tier, 'medium');
  // without bound_only (e.g. the frozen SpaceX replay, which has no midpoint_source) nothing changes
  const plain = buildSnapshotRecord(
    { ...live, bound_only: undefined, raw_inputs: raw_inputs.map(({ midpoint_source, ...r }) => r) },
    '1.19.0',
    null,
    cfg,
    null,
  );
  assert.equal(plain.snapshot.derived.bound_only, undefined);
  assert.equal(plain.snapshot.derived.markets.length, 4);
});

test('deadline curve (DERIVED legs): a one-sided live leg is marked and left out of the fit; windows still sum to 1', () => {
  const DAY = 86_400_000;
  const leg = (i, raw, src) => {
    const ms = Date.parse('2027-01-01T00:00:00Z') + i * 90 * DAY;
    return {
      id: `L${i}`,
      label: `leg ${i}`,
      deadline: { iso: new Date(ms).toISOString().slice(0, 10), ms },
      raw,
      bid: null,
      ask: null,
      volume: null,
      midpoint_source: src,
      settled: null,
    };
  };
  const t = buildTiming([leg(0, 0.1, 'clob_midpoint'), leg(1, 0.05, 'best_ask'), leg(2, 0.3, 'clob_midpoint')], 0);
  const l1 = t.legs.find((l) => l.id === 'L1');
  assert.equal(l1.bound_only, 'upper');
  assert.equal(l1.adjusted_probability, undefined);
  assert.equal(t.order_breaks, undefined); // the lone 5¢ ask no longer reads as a price drop
  assert.ok(Math.abs(t.windows.reduce((a, w) => a + w.probability, 0) - 1) < 1e-9);
  assert.equal(t.windows.length, 3);
});

test('categorical page (live Fed cuts): bound legs read "≤ 0.1¢", never a de-vigged percentage', async () => {
  const rec = await compute(FED);
  const html = renderToStaticMarkup(createElement(CategoricalDetailView, { record: rec, envelope: { lifecycle_state: 'OPEN' } }));
  const table = html.slice(html.indexOf('data-field="categorical-table"'));
  assert.equal((table.match(/≤ 0\.1¢/g) ?? []).length, rec.snapshot.derived.outcomes.filter((o) => o.bound_only && o.raw_probability === 0.001).length);
  assert.match(table, /one side only/);
});

test('ladder page list: one-sided rungs render as bounds (react-dom/server)', async () => {
  const { BoundOnlyList } = await import('../components/zones/BoundOnlyList.tsx');
  const html = renderToStaticMarkup(
    createElement(BoundOnlyList, {
      rungs: [
        { threshold: 3, label: '>$3', bound: 'upper', value: 0.7 },
        { threshold: 5, label: '>$5', bound: 'lower', value: 0.4 },
      ],
    }),
  );
  assert.ok(html.includes('&gt;$3</span> <span>≤ 70¢</span>'), html);
  assert.ok(html.includes('&gt;$5</span> <span>≥ 40¢</span>'), html);
  assert.equal(renderToStaticMarkup(createElement(BoundOnlyList, { rungs: [] })), '');
});
