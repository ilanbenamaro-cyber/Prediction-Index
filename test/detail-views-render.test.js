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
import { SHAPE_CASES, binaryRecord } from './helpers/shape-records.mjs';
import { buildHistory, narrativeBitsOf } from '../lib/detail-data.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { MarketDetailView } = await import('../components/zones/MarketDetailView.tsx');

const CASES = SHAPE_CASES;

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
