// PR 3.6 (CQ P2-9): renderToStaticMarkup smoke tests for the six detail views — binary, survival, bucket, touch,
// categorical, deadline_cdf — through MarketDetailView's router, hermetically (scripts/dev/tsx-hooks.mjs, no Next, no
// network). Records come from the captured live fixtures in test/fixtures (computed through lib/compute.mjs with a
// stubbed fetch); binary and touch have no live fixture, so they are built by core's own builders from small inputs.
// Each is rendered with three history states (none yet, a read error, a short series). Asserts: no "NaN", no
// "undefined", no "Infinity", no "[object Object]" anywhere in the markup, and no kind-coloured (green/amber) Trade
// control — the detail views link out to the market, they never render a Trade button, tradable or not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadFixture, computeFromFixture } from './helpers/fixture-records.mjs';
import { buildBinaryRecord } from '../core/binary.js';
import { buildTouchRecord } from '../core/touch-record.js';
import { buildHistory, narrativeBitsOf } from '../lib/detail-data.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { MarketDetailView } = await import('../components/zones/MarketDetailView.tsx');

const ROUTER = loadFixture('router-live-2026-12');
const BUCKET = loadFixture('bucket-guard-live-2026-12');
const ONE_SIDED = loadFixture('one-sided-live-2026-12');

function binaryRecord() {
  const live = {
    fetched_at: '2026-12-17T14:47:00Z',
    endpoints: ['g'],
    raw_inputs: [
      { token_id: 'y', threshold: 1, midpoint: '0.004', best_bid: '0.003', best_ask: '0.005', volume: 125000 },
      { token_id: 'n', threshold: 0, midpoint: '0.996', best_bid: '0.995', best_ask: '0.997', volume: 125000 },
    ],
    raw_sha256: 'a'.repeat(64),
    probability: 0.004,
    probability_no: 0.996,
    total_volume: 250000,
    yes_best_bid: 0.003,
    yes_best_ask: 0.005,
    midpoint_fallback: null,
    liquidity: null,
    title: 'Will X happen before 2027?',
    end_date: '2026-12-31T23:59:00Z',
  };
  const config = {
    id: 'bin',
    name: 'Will X happen before 2027?',
    kind: 'binary',
    platform: 'polymarket',
    market_url: 'https://polymarket.com/event/bin',
    resolves: '2026-12-31',
  };
  return buildBinaryRecord(live, '1.0.0', config, { state: 'OPEN' });
}

function touchRecord() {
  const live = {
    fetched_at: '2026-12-17T14:47:00Z',
    endpoints: [],
    raw_inputs: [],
    raw_sha256: 'b'.repeat(64),
    high_series: [
      { level: 80, prob: 0.9 },
      { level: 90, prob: 0.4 },
      { level: 100, prob: 0.1 },
    ],
    low_series: [
      { level: 60, prob: 0.1 },
      { level: 70, prob: 0.6 },
    ],
    implied_range: { low: 68, high: 92, confidence: 0.5 },
    unit: '',
    total_volume: 1_234_567,
  };
  const config = { id: 'wti', name: 'WTI hit', platform: 'polymarket', market_url: 'https://polymarket.com/event/wti', resolves: '2027-01-31' };
  return buildTouchRecord(live, '1.7.1', config, { state: 'OPEN' });
}

const CASES = [
  ['binary', async () => binaryRecord(), 'binary'],
  ['survival', () => computeFromFixture(ROUTER, 'ink-fdv-above-one-day-after-launch'), undefined],
  ['bucket', () => computeFromFixture(BUCKET, 'amazons-market-cap-end-of-2026'), undefined],
  ['bucket (guarded, raw only)', () => computeFromFixture(BUCKET, 'jensen-huang-net-worth-on-december-31-2026'), undefined],
  ['touch', async () => touchRecord(), 'directional_touch'],
  ['categorical', () => computeFromFixture(ONE_SIDED, 'how-many-fed-rate-cuts-in-2026'), 'categorical'],
  ['deadline_cdf', () => computeFromFixture(ROUTER, 'will-noble-launch-a-token-by'), 'deadline_cdf'],
];

const row = (rec, date) => ({
  snapshot_date: date,
  snapshot_hour: 18,
  source: 'cron',
  kind: rec.snapshot.derived.kind ?? 'threshold_ladder',
  implied_median: rec.snapshot.derived.implied_median ?? null,
  implied_mean: rec.snapshot.derived.implied_mean ?? null,
  probability: rec.snapshot.derived.probability ?? null,
  confidence_tier: 'medium',
  record: rec,
});
const HIST_STATES = {
  'no history': () => [[], {}],
  'read error': () => [[], { readError: true }],
  'short series': (rec) => [['2026-12-15', '2026-12-16', '2026-12-17'].map((d) => row(rec, d)), { backfillStatus: 'done' }],
};

const BAD = ['NaN', 'undefined', 'Infinity', '[object Object]'];
const KIND_TRADE = /<a[^>]*class="[^"]*(?:tone-g|tone-s|is-g|is-s|btn-g|btn-s)[^"]*"[^>]*>[^<]*Trade/;

for (const [name, make, kind] of CASES) {
  test(`detail view renders cleanly: ${name}`, async () => {
    const rec = await make();
    assert.equal(rec.snapshot.derived.kind, kind, `${name} routes to the expected view`);
    for (const [state, h] of Object.entries(HIST_STATES)) {
      const [rows, o] = h(rec);
      const hist = buildHistory(rows, rec, o);
      const html = renderToStaticMarkup(
        createElement(MarketDetailView, {
          record: rec,
          envelope: { market_id: rec.asset?.id ?? 'm', lifecycle_state: 'OPEN' },
          hist,
          deltas: [],
          movers: { kind: 'ladder', movers: [], period: '30d' },
          narrativeBits: narrativeBitsOf(rows, hist),
          legMovement: null,
          timingEdges: [],
        }),
      );
      assert.ok(html.length > 500, `${name} / ${state}: rendered something`);
      for (const bad of BAD) {
        const i = html.indexOf(bad);
        assert.ok(i < 0, `${name} / ${state}: markup contains "${bad}": …${html.slice(Math.max(0, i - 160), i + 60)}`);
      }
      assert.doesNotMatch(html, KIND_TRADE, `${name} / ${state}: a kind-coloured Trade control`);
      if (o.readError) assert.match(html, /History unavailable \(read error\)/, `${name}: a read error is said, not "Collecting"`);
    }
  });
}

test('binary hero: a 0.4% market reads "<1%", never "0%" (VX P2-10)', () => {
  const rec = binaryRecord();
  const hist = buildHistory([], rec);
  const html = renderToStaticMarkup(
    createElement(MarketDetailView, {
      record: rec,
      envelope: { market_id: 'bin', lifecycle_state: 'OPEN' },
      hist,
      deltas: [],
      movers: { movers: [] },
      narrativeBits: {},
    }),
  );
  assert.match(html, /data-field="probability">&lt;1%</);
});
