// test/market-view.test.js — the ONE market view (PR 5.4, VX P1-9, P1-11, P1-14, P1-1, P2-4, P2-8, P2-9): both routes
// render components/market/MarketView.tsx; every shape leads with its price history; with no history the chart says
// why ("History starts when this market is first viewed"); rows and opportunities link both ways; the phone strip sits
// under the hero; the deadline page shows its timing curve and says each date once. Hermetic (tsx hooks, fixtures).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { marketFixture, marketOppsFixture, MARKET_SHAPES } from './fixtures/gallery/index.mjs';
import { buildHistory } from '../lib/detail-data.mjs';
import { historyEmptyText } from '../lib/format-detail.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { MarketView } = await import('../components/market/MarketView.tsx');

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const render = (shape, { hist, opps } = {}) => {
  const m = marketFixture(shape);
  return renderToStaticMarkup(
    createElement(MarketView, { slug: `gallery-${shape}`, detail: { ...m, hist: hist ?? m.hist }, opps: opps ?? marketOppsFixture(shape) }),
  );
};

test('both routes render the one MarketView (the watchlist adds only its rail)', () => {
  for (const f of ['app/(app)/markets/page.tsx', 'app/(app)/watchlist/page.tsx']) {
    assert.match(read(f), /<MarketPage id=\{m\} retryHref=/, f);
    assert.doesNotMatch(read(f), /DetailData|MarketDetailView /, f);
  }
  assert.match(read('components/market/MarketPage.tsx'), /<MarketView slug=\{id\} detail=\{detail\} opps=\{opps\}/);
});

test('every shape: price history before the shape content, a Polymarket subtitle, the opportunities panel', () => {
  for (const shape of MARKET_SHAPES) {
    const html = render(shape);
    assert.match(html, /data-zone="market-view"/, shape);
    assert.match(html, /data-field="history-chart"/, `${shape}: price history`);
    assert.match(html, /data-field="market-opportunities"/, shape);
    assert.match(html, /class="detail-sub muted">Polymarket/, `${shape}: subtitle names the exchange (VX P2-4)`);
    const hist = html.indexOf('data-field="trend-history"');
    for (const later of ['data-field="key-metrics"', 'data-field="timing-bars"', 'data-field="categorical-table"', 'data-field="ladder"']) {
      const at = html.indexOf(later);
      if (at >= 0) assert.ok(hist < at, `${shape}: history comes before ${later}`);
    }
    assert.doesNotMatch(html, /Backfilling history/, shape);
  }
});

test('no history yet: the chart says why, by backfill status (never a bare "Backfilling…")', () => {
  const m = marketFixture('binary');
  for (const status of [null, 'pending', 'failed', 'no_history']) {
    const html = render('binary', { hist: buildHistory([], m.record, { backfillStatus: status }) });
    assert.ok(
      html.includes(historyEmptyText(status).replace(/’/g, '&#x27;').slice(0, 30)) || html.includes(historyEmptyText(status).slice(0, 30)),
      String(status),
    );
  }
  assert.match(historyEmptyText(null), /^History starts when this market is first viewed/);
  assert.equal(historyEmptyText('done'), null);
});

test('two-way links: rows carry G/S chips to their opportunity; each opportunity links back to its row', () => {
  const html = render('survival');
  assert.match(html, /id="row-t0_5"/);
  assert.match(html, /data-field="row-opps"/);
  assert.match(html, /href="\/\?open=e%3Agal-ink-1&amp;small=1"/);
  assert.match(html, /href="#row-t0_5"[^>]*data-field="opp-rows"|data-field="opp-rows"[^>]*href="#row-t0_5"/);
  const dl = render('deadline-cdf');
  assert.match(dl, /id="row-d_2315171"/);
  assert.match(dl, /Show its 2 rows in the table/);
});

test('phone strip under the hero names the count; none when the market has no opportunities', () => {
  const html = render('categorical');
  assert.match(html, /data-field="opp-strip"/);
  assert.match(html, /1 opportunity in this market/);
  assert.ok(html.indexOf('data-field="opp-strip"') < html.indexOf('data-field="trust"'), 'strip sits right under the hero');
  assert.doesNotMatch(render('bucket'), /data-field="opp-strip"/);
});

test('deadline page: the timing curve is drawn, each date said once, "collecting" said once', () => {
  const m = marketFixture('deadline-cdf');
  const movement = { d7: { status: 'collecting', days_have: 0, days_needed: 7 }, d30: { status: 'collecting', days_have: 0, days_needed: 30 } };
  const html = renderToStaticMarkup(createElement(MarketView, { slug: 'g', detail: { ...m, legMovement: movement }, opps: { state: 'empty' } }));
  assert.match(html, /data-chart="timing-curve"/);
  assert.doesNotMatch(html, /tl-date/, 'labels already say the date: no second "Dec 31, 2026" per row');
  assert.equal((html.match(/collecting \(/g) ?? []).length, 0);
  assert.equal((html.match(/data-field="movement-collecting"/g) ?? []).length, 1);
});

test('the watchlist picker has a visible label (VX P2-9)', () => {
  const src = read('components/zones/AddToWatchlist.tsx');
  assert.match(src, /<label className="detail-add-label" htmlFor=\{`add-target-\$\{slug\}`\}>Add to watchlist:<\/label>/);
  assert.match(src, /id=\{`add-target-\$\{slug\}`\}/);
  assert.doesNotMatch(src, /aria-label="Add to which watchlist"/);
});
