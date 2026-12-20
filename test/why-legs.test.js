// test/why-legs.test.js — PR P1-7: the plain-English "why these legs never all lose" line per edge
// (lib/edge-format.mjs whyLegsLine), one template per family, shown in the TradeTicket (edge page and drawer) and on
// the guaranteed card. It reads only the stored family + legs (+ payout when present) and says nothing when unsure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { whyLegsLine } from '../lib/edge-format.mjs';
import { ticketModel } from '../lib/detail-view.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);

const q = (s) => ({ question: s });

test('exclusive basket: NO on every outcome, at most one can resolve Yes', () => {
  const legs = ['A', 'B', 'C', 'D'].map((x) => ({ side: 'NO', ...q(`Will ${x} win the 2027 election?`) }));
  assert.equal(
    whyLegsLine({ family: 'exclusive', payout: 3, legs }),
    'Only one of these 4 outcomes can resolve Yes, so at least 3 of your 4 NO legs pay $1 each.',
  );
  assert.equal(whyLegsLine({ family: 'exclusive', legs }), whyLegsLine({ family: 'exclusive', payout: 3, legs }), 'payout optional (card items)');
  assert.equal(whyLegsLine({ family: 'exclusive', payout: 4, legs }), null, 'a payout that does not match n − 1');
  assert.equal(whyLegsLine({ family: 'exclusive', legs: [{ ...legs[0], side: 'YES' }, ...legs.slice(1)] }), null, 'a YES leg');
  assert.equal(whyLegsLine({ family: 'exclusive', legs: legs.slice(0, 1) }), null, 'one leg');
});

test('threshold ladder ("above"): YES on the lower bar, NO on the higher one', () => {
  const edge = {
    family: 'threshold',
    payout: 1,
    legs: [
      { side: 'YES', ...q('Will Ink FDV be above $500M one day after launch?') },
      { side: 'NO', ...q('Will Ink FDV be above $1B one day after launch?') },
    ],
  };
  assert.equal(
    whyLegsLine(edge),
    '“$1B one day after launch” is the higher bar: it can’t resolve Yes while “$500M one day after launch” resolves No, so your two legs never both lose and one pays $1.',
  );
});

test('threshold ladder ("below"): the NO leg is the lower cap', () => {
  const edge = {
    family: 'threshold',
    legs: [
      { side: 'YES', ...q('Will BTC close below $100k on Dec 31?') },
      { side: 'NO', ...q('Will BTC close below $90k on Dec 31?') },
    ],
  };
  assert.match(whyLegsLine(edge), /^“\$90k on Dec 31” is the lower cap: it can’t resolve Yes while “\$100k on Dec 31” resolves No/);
});

test('deadline pair: the NO leg is the earlier deadline', () => {
  const edge = {
    family: 'deadline',
    payout: 1,
    legs: [
      { side: 'YES', ...q('Will Noble launch a token by June 30, 2027?') },
      { side: 'NO', ...q('Will Noble launch a token by March 31, 2027?') },
    ],
  };
  assert.equal(
    whyLegsLine(edge),
    '“March 31, 2027” is the earlier deadline: it can’t resolve Yes while “June 30, 2027” resolves No, so your two legs never both lose and one pays $1.',
  );
});

test('never a wrong reason: unknown family, swapped sides, wrong count or payout, missing text → null', () => {
  const pair = [
    { side: 'YES', ...q('Will X happen by June 30, 2027?') },
    { side: 'NO', ...q('Will X happen by March 31, 2027?') },
  ];
  assert.equal(whyLegsLine({ family: 'calibration', legs: pair }), null);
  assert.equal(whyLegsLine({ family: 'deadline', legs: [...pair].reverse() }), null, 'NO first: not the detect.js order');
  assert.equal(whyLegsLine({ family: 'deadline', legs: [...pair, pair[0]] }), null);
  assert.equal(whyLegsLine({ family: 'deadline', payout: 2, legs: pair }), null);
  assert.equal(whyLegsLine({ family: 'deadline', legs: [pair[0], { side: 'NO', question: '  ' }] }), null);
  assert.equal(whyLegsLine({}), null);
  assert.equal(whyLegsLine(null), null);
});

test('the ticket carries the line for an edge, never for a signal, and the TradeTicket renders it', async () => {
  const edge = {
    family: 'deadline',
    payout: 1,
    shares: 100,
    perShareCost: 0.95,
    net: 3,
    daysToResolution: 30,
    legs: [
      { side: 'YES', ...q('Will Noble launch a token by June 30, 2027?') },
      { side: 'NO', ...q('Will Noble launch a token by March 31, 2027?') },
    ],
  };
  const t = ticketModel(edge);
  assert.equal(t.why, whyLegsLine(edge));
  assert.equal(ticketModel({ side: 'YES', shares: 10, perShareCost: 0.9, daysToEnd: 3 }).why, null);
  const { TradeTicket } = await import('../components/ui/TradeTicket.tsx');
  const html = renderToStaticMarkup(createElement(TradeTicket, { item: edge }));
  assert.match(html, /<p class="ticket-why" data-field="why-line">“March 31, 2027” is the earlier deadline/);
  const sig = renderToStaticMarkup(createElement(TradeTicket, { item: { side: 'YES', shares: 10, perShareCost: 0.9, daysToEnd: 3 } }));
  assert.doesNotMatch(sig, /why-line/);
});
