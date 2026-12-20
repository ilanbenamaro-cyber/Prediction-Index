// test/exposure-groups.test.js — PR 4.4 (DQ P1-4): statistical signals grouped by driver (the bin's category +
// horizon) and, inside a group, by event; counts only, never a summed $ or EV. Guaranteed edges are not grouped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpportunities,
  parseOppParams,
  driverOf,
  driverKey,
  driverLabel,
  exposureGroups,
  exposureText,
  eventKeyOf,
} from '../lib/opportunities-format.mjs';
import { edgeListRowFromCurrent } from '../lib/opportunities-list-read.mjs';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const fresh = new Date(NOW - 30_000).toISOString();
const hex = (c) => c.repeat(16);
const calRow = (c, o = {}) => ({
  first_seen_at: fresh,
  signal: {
    id: hex(c),
    marketId: `m-${c}`,
    question: `Q ${c}?`,
    eventSlug: 'btc-dec',
    eventTitle: 'Bitcoin price on Dec 20?',
    slug: `s-${c}`,
    side: 'NO',
    ask: 0.91,
    bin: { n: 900, rate: 0.03, lo: 0.02, hi: 0.04 },
    binKey: 'crypto|9|H1',
    binsVersion: 'bv',
    evPerShare: 0.03,
    shares: 100,
    perShareCost: 0.92,
    daysToEnd: 2,
    tradable: true,
    reason: null,
    computedAt: fresh,
    ...o,
  },
});
const edgeRow = (c) =>
  edgeListRowFromCurrent({
    id: hex(c),
    first_seen_at: fresh,
    edge: {
      id: hex(c),
      family: 'threshold',
      eventId: 'e',
      eventSlug: 'btc-dec',
      eventTitle: 'Bitcoin price on Dec 20?',
      legs: [
        { marketId: 'a', side: 'YES', question: 'A?' },
        { marketId: 'b', side: 'NO', question: 'B?' },
      ],
      booksUsed: [[{ price: 0.5, size: 1 }], [{ price: 0.4, size: 1 }]],
      shares: 100,
      perShareCost: 0.9,
      net: 5,
      netPerShare: 0.05,
      annualized: 0.5,
      daysToResolution: 30,
      tradable: true,
      reason: null,
      computedAt: fresh,
    },
  });

test('driver keys and labels come from the bin key (category|band|horizon)', () => {
  const it = { bin: { key: 'crypto|9|H1' } };
  assert.deepEqual(driverOf(it), { category: 'crypto', horizon: 'H1' });
  assert.equal(driverKey(it), 'crypto|H1');
  assert.equal(driverKey({ bin: { key: 'crypto|3|H1' } }), 'crypto|H1'); // the band is not part of the driver
  assert.notEqual(driverKey({ bin: { key: 'crypto|9|H2' } }), 'crypto|H1'); // the horizon is
  assert.deepEqual(driverOf({ bin: {} }), { category: 'unknown', horizon: 'unknown' });
  assert.equal(driverLabel({ category: 'crypto', horizon: 'H1' }), 'crypto, ≤ 3 days to end');
  assert.equal(driverLabel({ category: 'finance_econ', horizon: 'H2' }), 'finance/econ, 4–14 days to end');
  assert.equal(driverLabel({ category: 'unknown', horizon: 'H9' }), 'unknown category, unknown horizon');
  assert.equal(exposureText({ signals: 12, label: 'crypto, ≤ 3 days to end' }), '12 signals ≈ 1 exposure (crypto, ≤ 3 days to end)');
  assert.equal(exposureText({ signals: 1, label: 'x' }), '1 signal ≈ 1 exposure (x)');
  assert.equal(eventKeyOf({ eventSlug: 'e1', key: 'c:1' }), 'ev:e1');
  assert.equal(eventKeyOf({ eventSlug: null, key: 'c:1' }), 'item:c:1');
});

test('groups by driver, then by event, in list order; guaranteed edges are not grouped', () => {
  const rows = [
    calRow('a', { evPerShare: 0.09 }),
    calRow('b', { evPerShare: 0.08, eventSlug: 'eth-dec', eventTitle: 'Ethereum price on Dec 20?' }),
    calRow('c', { evPerShare: 0.07, binKey: 'sports|2|H1', eventSlug: 'nba', eventTitle: 'NBA game' }),
    calRow('d', { evPerShare: 0.06, binKey: 'crypto|8|H1' }),
    calRow('e', { evPerShare: 0.05, binKey: 'crypto|9|H2', eventSlug: 'btc-jan', eventTitle: 'Bitcoin in January?' }),
  ];
  const v = buildOpportunities({ edgeRows: [edgeRow('z')], calRows: rows, filters: parseOppParams({}), nowMs: NOW });
  assert.deepEqual(
    v.statGroups.map((g) => [g.key, g.signals]),
    [
      ['crypto|H1', 3],
      ['sports|H1', 1],
      ['crypto|H2', 1],
    ],
  );
  const g = v.statGroups[0];
  assert.deepEqual(
    g.events.map((e) => [e.title, e.items.map((it) => it.id)]),
    [
      ['Bitcoin price on Dec 20?', [hex('a'), hex('d')]],
      ['Ethereum price on Dec 20?', [hex('b')]],
    ],
  );
  assert.equal(v.counts.exposures, 3);
  assert.equal(v.counts.signals, 5);
  // every listed signal carries its group; the card copy is a count
  assert.deepEqual(v.statisticalCards[0].exposure, { key: 'crypto|H1', label: 'crypto, ≤ 3 days to end', signals: 3 });
  // counts only: a group carries no money field at all
  assert.deepEqual(Object.keys(g).sort(), ['category', 'events', 'horizon', 'items', 'key', 'label', 'signals', 'sub', 'title']);
  assert.equal(g.title, '3 signals ≈ 1 exposure (crypto, ≤ 3 days to end)');
  assert.equal(g.sub, '2 events · they win or lose together');
  assert.equal(v.exposureSummary, '5 signals listed ≈ 3 exposures (same driver: they win or lose together)');
  assert.equal(v.statisticalCards[0].exposureLine, '1 of 3 signals ≈ 1 exposure (crypto, ≤ 3 days to end)');
  assert.deepEqual(Object.keys(g.events[0]).sort(), ['head', 'items', 'key', 'slug', 'title']);
  assert.equal(g.events[0].head, 'Bitcoin price on Dec 20? · 2 signals');
  // no string a group carries mentions money
  assert.doesNotMatch(JSON.stringify([g.title, g.sub, g.events.map((e) => e.head)]), /\$/);
  // guaranteed edges stay out of the groups even when they share the event
  assert.ok(v.statGroups.every((x) => x.items.every((it) => it.kind === 'statistical')));
  assert.deepEqual(
    exposureGroups(v.table).map((x) => x.signals),
    [3, 1, 1],
  );
  // type=guaranteed: no groups
  assert.equal(
    buildOpportunities({ edgeRows: [edgeRow('z')], calRows: rows, filters: parseOppParams({ type: 'guaranteed' }), nowMs: NOW }).statGroups.length,
    0,
  );
});

test('groups count only what the filters list (untradable signals join with all=1)', () => {
  const rows = [calRow('a'), calRow('b', { tradable: false, reason: 'below_min_order' })];
  assert.equal(buildOpportunities({ calRows: rows, filters: parseOppParams({}), nowMs: NOW }).statGroups[0].signals, 1);
  assert.equal(buildOpportunities({ calRows: rows, filters: parseOppParams({ all: '1' }), nowMs: NOW }).statGroups[0].signals, 2);
});
