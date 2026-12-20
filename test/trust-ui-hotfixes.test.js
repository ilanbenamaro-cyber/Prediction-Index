// test/trust-ui-hotfixes.test.js — PR 1.14 (audit 2026-12 CQ P0-4, P1-4; FE P0-1; VX P0-3, P0-4). Hermetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as staleness from '../lib/staleness.mjs';
import * as screener from '../lib/screener-format.mjs';
import { quoteButton, quoteAged, shouldRefresh, REFRESH_MIN_MS, TICK_MS } from '../lib/live-quote.mjs';
import { keyInScope, shortcutsEnabled } from '../lib/kbd-scope.mjs';
import { statLabels, sidebarLines, calItem, edgeItem } from '../lib/opportunities-format.mjs';
import { QuoteLink } from '../components/opportunities/quote-link.mjs';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();

// --- isStale: one rule, reachable from both import paths ---------------------------------------------------------
test('isStale/STALE_MS: the server path re-exports the client-safe module (same function object, same value)', () => {
  assert.equal(screener.isStale, staleness.isStale);
  assert.equal(screener.STALE_MS, staleness.STALE_MS);
  assert.equal(staleness.STALE_MS, 3 * 60_000);
});

test('isStale behaviour is identical from both paths (boundary, unparseable, missing)', () => {
  for (const at of [ago(30_000), ago(180_000), ago(180_001), ago(3_600_000), 'nope', null, undefined]) {
    assert.equal(screener.isStale(at, NOW), staleness.isStale(at, NOW), String(at));
  }
  assert.equal(staleness.isStale(ago(180_000), NOW), false); // exactly 3 min: not yet stale (strictly older)
  assert.equal(staleness.isStale(ago(180_001), NOW), true);
  assert.equal(staleness.isStale(null, NOW), true);
  assert.equal(quoteAged(ago(180_001), NOW), true); // the island's clock verdict is the shared rule
});

test('lib/staleness.mjs is client-safe: no imports at all', () => {
  const src = readFileSync(new URL('../lib/staleness.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m);
});

// --- Trade button model + markup ---------------------------------------------------------------------------------
test('quoteButton: kind colour only for fresh + tradable; aged → quiet "View · quote aged"', () => {
  assert.equal(quoteButton({ kind: 'guaranteed', tradable: true, stale: false }).className, 'btn btn-g');
  assert.equal(quoteButton({ kind: 'statistical', tradable: true, stale: false }).className, 'btn btn-s');
  for (const kind of ['guaranteed', 'statistical']) {
    for (const variant of ['card', 'drawer']) {
      const b = quoteButton({ kind, tradable: true, stale: true, variant, legs: 2 });
      assert.equal(b.live, false);
      assert.doesNotMatch(b.className, /btn-g|btn-s/);
      assert.match(b.className, /btn-quiet/);
      assert.equal(b.text, 'View · quote aged ↗');
    }
    const ext = quoteButton({ kind, tradable: true, stale: true, variant: 'ext' });
    assert.doesNotMatch(ext.className, /tone-g|tone-s/);
  }
  assert.equal(quoteButton({ kind: 'guaranteed', tradable: false, stale: false }).text, 'View on Polymarket ↗');
  assert.equal(quoteButton({ kind: 'guaranteed', tradable: true, stale: false, variant: 'drawer', legs: 2 }).text, 'Trade the legs on Polymarket ↗');
  assert.equal(quoteButton({ kind: 'statistical', tradable: true, stale: false, variant: 'ext' }).className, 'opp-ext tone-s');
  assert.equal(quoteButton({ kind: 'guaranteed', tradable: true, stale: false, variant: 'ext' }).className, 'opp-ext tone-g');
});

test('rendered markup: a stale item (fixture through edgeItem/calItem) renders a neutral link, never a kind colour', () => {
  const staleAt = ago(10 * 60_000);
  const e = edgeItem(
    {
      first_seen_at: staleAt,
      edge: {
        id: 'a'.repeat(16),
        family: 'threshold',
        eventSlug: 'btc',
        legs: [
          { marketId: 'm1', token: 't1', side: 'YES', question: 'BTC above $110k on Dec 31?', slug: 'a' },
          { marketId: 'm2', token: 't2', side: 'NO', question: 'BTC above $115k on Dec 31?', slug: 'b' },
        ],
        booksUsed: [],
        shares: 100,
        perShareCost: 0.98,
        net: 2,
        netPerShare: 0.02,
        tradable: true,
        computedAt: staleAt,
      },
    },
    { nowMs: NOW },
  );
  const c = calItem(
    {
      first_seen_at: staleAt,
      signal: {
        id: 'b'.repeat(16),
        marketId: 'mc',
        question: 'Q?',
        eventSlug: 'ev',
        slug: 's',
        side: 'NO',
        ask: 0.95,
        bin: { n: 10, rate: 0.9, lo: 0.8, hi: 0.95 },
        evPerShare: 0.02,
        shares: 100,
        perShareCost: 0.95,
        tradable: true,
        computedAt: staleAt,
      },
    },
    { nowMs: NOW },
  );
  for (const it of [e, c]) {
    assert.equal(it.stale, true);
    assert.equal(it.computedAt, staleAt);
    for (const variant of ['card', 'drawer', 'ext']) {
      const html = renderToStaticMarkup(createElement(QuoteLink, { href: it.url, kind: it.kind, tradable: it.tradable, stale: it.stale, variant }));
      assert.doesNotMatch(html, /btn-g|btn-s|tone-g|tone-s/, `${it.kind} ${variant}: ${html}`);
      assert.match(html, /data-quote="aged"/);
    }
  }
  // the fresh twin is kind-coloured (the test would catch a model that is always quiet)
  const fresh = renderToStaticMarkup(createElement(QuoteLink, { href: 'https://polymarket.com/event/x', kind: 'guaranteed', tradable: true, stale: false }));
  assert.match(fresh, /class="btn btn-g"/);
  assert.match(fresh, />Trade on Polymarket<span aria-hidden="true"> ↗<\/span><span class="sr-only"> \(opens in new tab\)<\/span></);
  // FE P2-2: the icon-only table link is named, and says it opens a new tab
  const ext = renderToStaticMarkup(
    createElement(QuoteLink, { href: 'https://polymarket.com/event/x', kind: 'guaranteed', tradable: true, stale: false, variant: 'ext' }),
  );
  assert.match(ext, /aria-label="Trade on Polymarket \(opens in new tab\)"/);
});

test('shouldRefresh: only aged + visible, at most once per minute', () => {
  assert.equal(TICK_MS, 15_000);
  assert.equal(shouldRefresh({ aged: true, visible: true, lastRefreshMs: NOW - REFRESH_MIN_MS, nowMs: NOW }), true);
  assert.equal(shouldRefresh({ aged: true, visible: true, lastRefreshMs: NOW - REFRESH_MIN_MS + 1, nowMs: NOW }), false);
  assert.equal(shouldRefresh({ aged: true, visible: false, lastRefreshMs: 0, nowMs: NOW }), false);
  assert.equal(shouldRefresh({ aged: false, visible: true, lastRefreshMs: 0, nowMs: NOW }), false);
});

test('the home renders every Trade link through LiveQuote (no hard-coded kind button left)', () => {
  const src = readFileSync(new URL('../components/opportunities/Opportunities.tsx', import.meta.url), 'utf8');
  // PR 5.3: the table body and the card markup render from compact data in their own files
  const rows = readFileSync(new URL('../components/opportunities/AllRows.tsx', import.meta.url), 'utf8');
  const card = readFileSync(new URL('../components/opportunities/OppCardBody.tsx', import.meta.url), 'utf8');
  for (const s of [src, rows, card]) assert.doesNotMatch(s, /btn-g|btn-s'|className="opp-ext"/);
  assert.equal((src.match(/<LiveQuote /g) ?? []).length, 2); // drawer leg, drawer button
  assert.equal((rows.match(/<LiveQuote /g) ?? []).length, 1); // table row
  assert.equal((card.match(/<LiveQuote /g) ?? []).length, 1); // card
});

// --- keyboard scope ----------------------------------------------------------------------------------------------
const body = { tagName: 'BODY' };
test('keyInScope: required cases', () => {
  assert.equal(keyInScope({ key: 'ArrowDown', pathname: '/watchlist', target: body }), true); // body on /watchlist
  assert.equal(keyInScope({ key: 'ArrowDown', pathname: '/watchlist', target: { tagName: 'INPUT' } }), false); // input
  for (const key of ['ArrowDown', 'ArrowUp', 'j', 'k', 'r', 'h', 'Enter']) {
    assert.equal(keyInScope({ key, pathname: '/', target: body }), false, `${key} on /`); // anything on /
    assert.equal(keyInScope({ key, pathname: '/', target: { tagName: 'DIV', inRail: true } }), false);
  }
});

test('keyInScope: targets, pages, toggle', () => {
  const wl = (target, key = 'j') => keyInScope({ key, pathname: '/watchlist', target });
  assert.equal(wl({ tagName: 'DIV', inRail: true }), true); // the rail
  assert.equal(wl({ tagName: 'DIV', inRail: false }), false); // some other element / the page's scroll box
  for (const tagName of ['BUTTON', 'A', 'SELECT', 'TEXTAREA']) assert.equal(wl({ tagName, inRail: true }), false, tagName);
  assert.equal(wl({ tagName: 'DIV', isContentEditable: true, inRail: true }), false);
  assert.equal(wl(null), false);
  // a market page: r/h act, arrows keep scrolling (no rail listens there)
  assert.equal(keyInScope({ key: 'r', pathname: '/markets', search: '?m=eth', target: body }), true);
  assert.equal(keyInScope({ key: 'ArrowDown', pathname: '/markets', search: '?m=eth', target: body }), false);
  assert.equal(keyInScope({ key: 'r', pathname: '/markets', search: '', target: body }), false);
  for (const p of ['/how-it-works', '/track-record', '/edge/abc']) assert.equal(keyInScope({ key: 'ArrowDown', pathname: p, target: body }), false);
  assert.equal(keyInScope({ key: 'x', pathname: '/watchlist', target: body }), false);
  assert.equal(keyInScope({ key: 'j', pathname: '/watchlist', target: body, enabled: false }), false);
  assert.equal(shortcutsEnabled(null), true);
  assert.equal(shortcutsEnabled('on'), true);
  assert.equal(shortcutsEnabled('off'), false);
});

// --- market-page sidebar labels ----------------------------------------------------------------------------------
const stat = (c, q, side, ask, ev, extra = {}) => ({
  kind: 'statistical',
  key: `c:${c}`,
  title: q,
  trade: `${side} @ ${ask.toFixed(3)}`,
  valueUsd: ev,
  legs: [{ side, question: q, ask, groupItemTitle: null, ...extra }],
});
test('sidebar: "NO · reach $1,900 · ask 0.952 · +$551.70 exp." from sibling questions', () => {
  const items = [
    stat('1', 'Will Ethereum reach $1,900 in December?', 'NO', 0.952, 551.7),
    stat('2', 'Will Ethereum reach $8,000 in December?', 'NO', 0.954, 1234.5),
    stat('3', 'Will Ethereum dip to $800 in December?', 'NO', 0.97, 12),
  ];
  assert.deepEqual(statLabels(items), ['reach $1,900', 'reach $8,000', 'dip to $800']);
  assert.deepEqual(sidebarLines(items), [
    'NO · reach $1,900 · ask 0.952 · +$551.70 exp.',
    'NO · reach $8,000 · ask 0.954 · +$1,234.50 exp.',
    'NO · dip to $800 · ask 0.970 · +$12.00 exp.',
  ]);
});

test('sidebar: groupItemTitle wins when present; a lone signal keeps its full question; guaranteed keeps its trade', () => {
  assert.deepEqual(
    statLabels([
      stat('1', 'Will ETH reach $1,900 in December?', 'NO', 0.9, 1, { groupItemTitle: '↑ $1,900' }),
      stat('2', 'Will ETH reach $800 in December?', 'NO', 0.9, 1),
    ]),
    ['↑ $1,900', 'reach $800'],
  );
  assert.deepEqual(statLabels([stat('1', 'BTC above $110k on Dec 31?', 'NO', 0.9, 1), stat('2', 'BTC above $115k on Dec 31?', 'NO', 0.9, 1)]), [
    'above $110k',
    'above $115k',
  ]);
  assert.deepEqual(statLabels([stat('1', 'Will ETH reach $1,900 in December?', 'YES', 0.1, 1)]), ['Will ETH reach $1,900 in December?']);
  const g = { kind: 'guaranteed', key: 'e:1', trade: 'YES $110k on Dec 31? + NO $115k on Dec 31?', valueUsd: 1400.5, legs: [] };
  assert.deepEqual(sidebarLines([g]), ['YES $110k on Dec 31? + NO $115k on Dec 31? · +$1,400.50']);
});

// --- history read error ------------------------------------------------------------------------------------------
test('detail data: a failed history/backfill read is logged, skips the backfill kick, and renders unavailable', async () => {
  // PR 3.6: the assembly moved to lib/detail-data.mjs; behavioural now (was a source grep of MarketDetailView.tsx).
  const { loadDetailData } = await import('../lib/detail-data.mjs');
  const logged = [];
  const kicked = [];
  const d = await loadDetailData('m1', {
    serve: async () => ({ status: 200, body: { record: { snapshot: { derived: { kind: 'binary' } } } } }),
    readHistoryLean: async () => {
      throw new Error('db down');
    },
    readBackfillStatus: async () => null,
    needsBackfill: () => true,
    scheduleBackfill: (id) => kicked.push(id),
    readDeadlineEdgesForEvent: async () => [],
    readWatch: async () => ({ orgs: [], visible: [] }),
    log: { error: (...a) => logged.push(String(a[0])) },
  });
  assert.equal(d.ok, true);
  assert.equal(d.hist.readError, true);
  assert.deepEqual(kicked, []);
  assert.deepEqual(logged, ['[detail] history read failed for m1:']);
  const th = readFileSync(new URL('../components/zones/TrendHistory.tsx', import.meta.url), 'utf8');
  assert.match(th, /if \(hist\.readError\) \{[\s\S]*History unavailable \(read error\)\./);
});
