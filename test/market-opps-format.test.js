// test/market-opps-format.test.js — two-way G/S links between a market page's table rows and its opportunities
// (PR 5.4). A leg links only to exactly one row; an ambiguous or unmatched leg links to nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { moneyIn, ladderRows, rowOppLinks, rowAnchor, oppStripLabel } from '../lib/market-opps-format.mjs';

const edge = (key, legs) => ({ key, kind: 'guaranteed', trade: 'YES a + NO b', legs });
const sig = (key, leg) => ({ key, kind: 'statistical', trade: `${leg.side} @ 0.950`, legs: [leg] });

test('moneyIn: absolute dollars with K/M/B/T suffixes and separators', () => {
  assert.deepEqual(moneyIn('Will Ink FDV be above $250M one day after launch?'), [250e6]);
  assert.deepEqual(moneyIn('Bitcoin above $100,000 on March 31?'), [100000]);
  assert.deepEqual(moneyIn('Will WTI hit $90 in January?'), [90]);
  assert.deepEqual(moneyIn('Ethereum $1.5k or $2T'), [1500, 2e12]);
  assert.deepEqual(moneyIn('no amount'), []);
  assert.deepEqual(moneyIn('$5 billion'), [5], 'a spelled-out word is not a suffix');
});

test('ladder rows link by the dollar amount in each leg question, across units', () => {
  const rows = ladderRows(
    [
      { threshold: 0.25, label: '>$0.25B' },
      { threshold: 0.5, label: '>$0.5B' },
      { threshold: 1, label: '>$1B' },
    ],
    'B',
  );
  const items = [
    edge('e:1', [
      { side: 'YES', question: 'Will Ink FDV be above $500M one day after launch?' },
      { side: 'NO', question: 'Will Ink FDV be above $250M one day after launch?' },
    ]),
    sig('c:1', { side: 'NO', question: 'Will Ink FDV be above $1B one day after launch?' }),
  ];
  const { byRow, byItem } = rowOppLinks(rows, items);
  assert.deepEqual(Object.keys(byRow).sort(), ['t0.25', 't0.5', 't1']);
  assert.equal(byRow['t0.5'][0].kind, 'guaranteed');
  assert.equal(byRow.t1[0].kind, 'statistical');
  assert.match(byRow.t1[0].href, /^\/\?open=c%3A1&small=1$/);
  assert.deepEqual(byItem['e:1'].sort(), ['t0.25', 't0.5']);
  assert.deepEqual(byItem['c:1'], ['t1']);
});

test('date and outcome rows link by groupItemTitle, else by the label as whole words in the question', () => {
  const rows = [
    { key: 'm1', label: 'December 31, 2026' },
    { key: 'm2', label: 'June 30, 2027' },
  ];
  const items = [
    sig('c:2', { side: 'NO', question: 'Will Noble launch a token by June 30, 2027?', groupItemTitle: 'June 30, 2027' }),
    edge('e:2', [
      { side: 'YES', question: 'Will Noble launch a token by December 31, 2026?' },
      { side: 'NO', question: 'Will Noble launch a token by June 30, 2027?' },
    ]),
  ];
  const { byRow, byItem } = rowOppLinks(rows, items);
  assert.deepEqual(byRow.m2.map((c) => c.key).sort(), ['c:2', 'e:2']);
  assert.deepEqual(byItem['e:2'].sort(), ['m1', 'm2']);
});

test('an ambiguous or unmatched leg links nowhere (a wrong link is worse than none)', () => {
  const rows = [
    { key: 'a', label: '1' },
    { key: 'b', label: '1 (25 bps)' },
  ];
  // "1" and "1 (25 bps)" both appear as words in this question → ambiguous → no link
  const { byRow } = rowOppLinks(rows, [sig('c:3', { side: 'YES', question: 'Will there be 1 (25 bps) cut?' })]);
  assert.deepEqual(byRow, {});
  const money = ladderRows([{ threshold: 1, label: '>$1B' }], 'B');
  assert.deepEqual(rowOppLinks(money, [sig('c:4', { side: 'YES', question: 'Above $2B?' })]).byRow, {});
  assert.deepEqual(rowOppLinks(money, [sig('c:5', { side: 'YES', question: 'Between $1B and $2B?' })]).byRow, {}, 'two amounts → no guess');
});

test('a percent ladder has no dollar level, so its rows only match by label', () => {
  const rows = ladderRows([{ threshold: 2, label: '>2%' }], '%');
  assert.equal(rows[0].money, null);
});

test('rowAnchor and the phone strip label', () => {
  assert.equal(rowAnchor('t0.25'), 'row-t0_25');
  assert.equal(oppStripLabel(0), null);
  assert.equal(oppStripLabel(1), '1 opportunity in this market');
  assert.equal(oppStripLabel(3), '3 opportunities in this market');
});
