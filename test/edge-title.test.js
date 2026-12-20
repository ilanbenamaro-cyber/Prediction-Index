// test/edge-title.test.js — VX P1-14: opportunity cards, the drawer and /edge/[id] fill the gamma title's blank the way
// MarketView does (lib/format-detail.mjs fillTitlePlaceholder, via edgeHeading), so "Ink FDV above ___ one day after
// launch?" never renders with "___". Hermetic: pure functions plus react-dom/server renders of the real components.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { edgeHeading, edgeTitleRange } from '../lib/format-detail.mjs';
import { edgeItem, calItem } from '../lib/opportunities-format.mjs';
import { edgeTitle } from '../lib/page-titles.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);

const NOW = Date.parse('2026-12-19T12:00:00Z');
const INK = {
  id: 'ink0000000000001',
  family: 'threshold',
  eventId: 'ev-ink',
  eventSlug: 'ink-fdv-above-one-day-after-launch',
  eventTitle: 'Ink FDV above ___ one day after launch?',
  legs: [
    { marketId: 'm1', token: 't1', side: 'YES', question: 'Ink FDV above $500M one day after launch?', slug: 'ink-500m' },
    { marketId: 'm2', token: 't2', side: 'NO', question: 'Ink FDV above $1B one day after launch?', slug: 'ink-1b' },
  ],
  payout: 1,
  maxLevels: 1,
  shares: 120,
  perShareCost: 0.93,
  gross: 8.4,
  net: 7.9,
  netPerShare: 0.0658,
  legShares: [120, 120],
  annualized: 0.4,
  daysToResolution: 60,
  minOrderShares: 5,
  tradable: true,
  reason: null,
  booksSha256: 'a'.repeat(64),
  booksUsed: [[{ price: '0.62', size: '500' }], [{ price: '0.31', size: '500' }]],
  computedAt: new Date(NOW - 30_000).toISOString(),
};
const ED = 'Ink FDV above $500M–$1B one day after launch?';

test('edgeHeading fills the Ink blank from the edge’s own legs, low first', () => {
  assert.equal(edgeHeading(INK), ED);
  assert.equal(edgeTitleRange(INK, INK.eventTitle), '$500M–$1B');
});

test('deadline pair: earlier date first; a basket (not a range) gets an ellipsis; no title → the legs’ shared words', () => {
  const dl = {
    family: 'deadline',
    eventTitle: 'Will Noble launch a token by ___?',
    legs: [
      { side: 'YES', question: 'Will Noble launch a token by June 30, 2027?' },
      { side: 'NO', question: 'Will Noble launch a token by March 31, 2027?' },
    ],
  };
  assert.equal(edgeHeading(dl), 'Will Noble launch a token by March 31, 2027 – June 30, 2027?');
  const basket = {
    family: 'exclusive',
    eventTitle: 'Who wins ___?',
    legs: [
      { side: 'NO', question: 'Will A win?' },
      { side: 'NO', question: 'Will B win?' },
    ],
  };
  assert.equal(edgeHeading(basket), 'Who wins …?');
  assert.equal(edgeHeading({ family: 'exclusive', eventTitle: 'Fed decision in January', legs: basket.legs }), 'Fed decision in January');
  assert.equal(edgeHeading({ family: 'threshold', legs: [] }), null);
  // a title whose anchor word is not in a leg: never a guessed fill, just the ellipsis
  assert.equal(edgeHeading({ ...INK, eventTitle: 'Ink valuation hits ___?' }), 'Ink valuation hits …?');
});

test('card item, drawer, /edge page and its tab: no "___" anywhere', async () => {
  const it = edgeItem({ edge: INK, leg_asks: [0.62, 0.31], first_seen_at: INK.computedAt }, { nowMs: NOW });
  assert.equal(it.title, ED);
  assert.equal(edgeTitle(INK, INK.id, edgeHeading(INK)), `Edge: ${ED}`);
  const { EdgeDetail } = await import('../components/screener/EdgeDetail.tsx');
  for (const compact of [false, true]) {
    const html = renderToStaticMarkup(
      createElement(EdgeDetail, {
        edge: INK,
        current: true,
        firstSeenAt: INK.computedAt,
        updatedAt: INK.computedAt,
        events: [],
        canonical: '[]',
        nowMs: NOW,
        compact,
      }),
    );
    assert.ok(!html.includes('___'), `EdgeDetail compact=${compact} renders "___"`);
    // the full page has the h1; the drawer (compact) puts the card item's title in its own heading (Opportunities.tsx)
    if (!compact) assert.match(html, /<h1 class="dp-title" data-field="event-title">Ink FDV above \$500M–\$1B one day after launch\?<\/h1>/);
  }
  const { GuaranteedCard } = await import('../components/opportunities/Opportunities.tsx');
  const card = renderToStaticMarkup(
    createElement(GuaranteedCard, { it: { ...it, stability: { label: 'steady', reopens: 0, openForMin: 5 } }, detailsHref: '/?open=x' }),
  );
  assert.ok(!card.includes('___'), 'the card renders "___"');
  assert.match(card, /<h3 class="opp-card-title">Ink FDV above \$500M–\$1B one day after launch\?<\/h3>/);
});

test('a statistical item’s event title (exposure group headers) never carries "___" either', () => {
  const row = {
    signal: {
      id: 's1',
      marketId: 'm9',
      question: 'Will Ethereum hit $5,000 by January 15?',
      eventTitle: 'Ethereum hits ___ by January 15?',
      side: 'NO',
      ask: 0.9,
      bin: { n: 400, rate: 0.04, lo: 0.03, hi: 0.05 },
      evPerShare: 0.02,
      shares: 100,
      perShareCost: 0.9,
      daysToEnd: 10,
      tradable: true,
      computedAt: new Date(NOW - 30_000).toISOString(),
    },
  };
  assert.equal(calItem(row, { nowMs: NOW }).eventTitle, 'Ethereum hits … by January 15?');
});
