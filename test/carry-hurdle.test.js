// test/carry-hurdle.test.js — PR 4.3 (ruling R7, DQ P1-3, DQ P2-6, PR P1-2): the user's hurdle on the headline,
// "below hurdle" chips, lock-up dates and dust rows on the Opportunities view model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOppParams,
  oppHref,
  buildOpportunities,
  parseHurdle,
  hurdleStatus,
  isDust,
  lockedUntilOf,
  lockText,
  aprText,
  hurdleText,
  hurdleChipText,
  hurdleLinks,
  HURDLE_APR_DEFAULT,
} from '../lib/opportunities-format.mjs';
import { edgeListRowFromCurrent } from '../lib/opportunities-list-read.mjs';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const fresh = new Date(NOW - 30_000).toISOString();
const hex = (c) => c.repeat(16);
const edgeRow = (c, o = {}) =>
  edgeListRowFromCurrent({
    id: hex(c),
    first_seen_at: new Date(NOW - 3_600_000).toISOString(),
    edge: {
      id: hex(c),
      family: 'threshold',
      eventId: 'e1',
      eventSlug: 'printr-fdv',
      eventTitle: 'Printr FDV one day after launch?',
      legs: [
        { marketId: 'm1', token: 't1', side: 'YES', question: 'Printr FDV above $100M?', slug: 'p100' },
        { marketId: 'm2', token: 't2', side: 'NO', question: 'Printr FDV above $1B?', slug: 'p1b' },
      ],
      booksUsed: [[{ price: 0.5, size: 100 }], [{ price: 0.48, size: 100 }]],
      shares: 100,
      perShareCost: 0.98,
      gross: 2,
      net: 1.02,
      netPerShare: 0.0102,
      annualized: 0.0098,
      daysToResolution: 379,
      tradable: true,
      reason: null,
      computedAt: fresh,
      ...o,
    },
  });
const F = (sp = {}) => parseOppParams(sp);

test('hurdle parsing: percent per year, default 4, clamped 0–50, junk → default', () => {
  assert.equal(HURDLE_APR_DEFAULT, 0.04);
  assert.equal(parseHurdle(undefined), 0.04);
  assert.equal(parseHurdle(''), 0.04);
  assert.equal(parseHurdle('4'), 0.04);
  assert.equal(parseHurdle('6.5'), 0.065);
  assert.equal(parseHurdle('0'), 0);
  assert.equal(parseHurdle('-3'), 0);
  assert.equal(parseHurdle('120'), 0.5);
  assert.equal(parseHurdle('50'), 0.5);
  assert.equal(parseHurdle('2.345'), 0.0235); // 2 decimals of a percent
  for (const junk of ['abc', '4%', '1e3', 'Infinity', 'NaN', '0x10', ' ', '4,5']) assert.equal(parseHurdle(junk), 0.04, junk);
  assert.equal(F({ hurdle: '8' }).hurdleApr, 0.08);
  assert.equal(hurdleText(0.04), '4%/yr');
  assert.equal(hurdleText(0.065), '6.5%/yr');
  assert.equal(oppHref({ hurdle: '8', dust: '1' }, {}), '/?dust=1&hurdle=8');
});

test('headline: an edge at 0.98%/yr never headlines at the default; one at 6.1% does; ?hurdle=0 restores the old rule', () => {
  const rows = [
    edgeRow('a', { net: 30.4, annualized: 0.0098 }), // biggest $ but a 379-day lock at 0.98 %/yr
    edgeRow('b', { net: 2.31, annualized: 0.061, daysToResolution: 40 }),
  ];
  const def = buildOpportunities({ edgeRows: rows, filters: F({}), nowMs: NOW });
  assert.equal(def.best.id, hex('b'));
  assert.equal(def.hurdle.apr, 0.04);
  assert.equal(def.counts.belowHurdle, 1);
  // the below-hurdle edge stays listed, first by value, with a neutral chip status
  assert.deepEqual(
    def.guaranteedCards.map((it) => [it.id, it.hurdle]),
    [
      [hex('a'), 'below'],
      [hex('b'), 'meets'],
    ],
  );
  const zero = buildOpportunities({ edgeRows: rows, filters: F({ hurdle: '0' }), nowMs: NOW });
  assert.equal(zero.best.id, hex('a'));
  assert.equal(zero.counts.belowHurdle, 0);
  const eight = buildOpportunities({ edgeRows: rows, filters: F({ hurdle: '8' }), nowMs: NOW });
  assert.equal(eight.best, null);
  assert.equal(eight.counts.belowHurdle, 2);
  // the 0.98 %/yr edge alone: never a headline at the default, whatever its dollars
  assert.equal(buildOpportunities({ edgeRows: [edgeRow('a', { net: 500, annualized: 0.0098 })], filters: F({}), nowMs: NOW }).best, null);
});

test('hurdle status: unknown end date never headlines under a hurdle; < 1 day uses the 1-day lower bound', () => {
  assert.equal(hurdleStatus({ annualized: 0.039 }, 0.04), 'below');
  assert.equal(hurdleStatus({ annualized: 0.04 }, 0.04), 'meets');
  assert.equal(hurdleStatus({ annualized: null, days: null }, 0.04), 'unknown');
  assert.equal(hurdleStatus({ annualized: null, days: null }, 0), 'meets');
  assert.equal(hurdleStatus({ annualized: null, days: 0.5, perShare: 0.001, perShareCost: 0.99 }, 0.04), 'meets'); // ≥ 36.9 %/yr
  const v = buildOpportunities({ edgeRows: [edgeRow('c', { net: 9, annualized: null, daysToResolution: null })], filters: F({}), nowMs: NOW });
  assert.equal(v.best, null);
  assert.equal(v.guaranteedCards[0].hurdle, 'unknown');
});

test('lock-up: the latest leg end date, recovered from computedAt + daysToResolution, formatted "Dec 17, 2026"', () => {
  const end = Date.parse('2026-12-17T00:00:00Z');
  const computedAt = new Date(NOW - 12_345).toISOString();
  const days = Math.round(((end - Date.parse(computedAt)) / 86_400_000) * 1e6) / 1e6; // detect.js r6
  assert.equal(lockedUntilOf({ computedAt, daysToResolution: days }), '2026-12-17T00:00:00.000Z');
  assert.equal(lockText('2026-12-17T00:00:00.000Z'), 'locked until ≥ Dec 17, 2026 (resolution can be later)');
  assert.equal(lockedUntilOf({ computedAt, daysToResolution: null }), null);
  assert.equal(lockText(null), null);
  const it = buildOpportunities({ edgeRows: [edgeRow('a', { daysToResolution: 379 })], filters: F({ all: '1', small: '1' }), nowMs: NOW }).table[0];
  assert.equal(it.lockText, 'locked until ≥ Jan 1, 2028 (resolution can be later)');
  assert.equal(it.aprText, '0.98%/yr');
  assert.equal(aprText(0.0098), '0.98%/yr');
  assert.equal(aprText(0.061), '6.10%/yr');
  assert.equal(aprText(0.413), '41.3%/yr');
  assert.equal(aprText(null), '—');
});

test('dust: gross-positive first step, net ≤ 0 after fees; hidden by default with a count, not double-counted', () => {
  assert.equal(isDust({ gross: 0.4, net: -0.2 }), true);
  assert.equal(isDust({ net: 0 }), true); // list projection has no gross: every stored edge is gross-positive
  assert.equal(isDust({ gross: 0.4, net: 0.1 }), false);
  assert.equal(isDust({ gross: 0, net: -0.1 }), false);
  const rows = [
    edgeRow('a', { net: 3.2, annualized: 0.2, daysToResolution: 20 }),
    edgeRow('b', { net: -0.37, netPerShare: -0.0037, tradable: false, reason: 'net_not_positive' }),
    edgeRow('c', { net: -0.05, netPerShare: -0.0005, tradable: false, reason: 'net_not_positive' }),
    edgeRow('d', { net: 0.4, annualized: 0.2 }), // small, real
    edgeRow('e', { net: 4.4, tradable: false, reason: 'below_min_order' }), // untradable, real
  ];
  const v = buildOpportunities({ edgeRows: rows, filters: F({}), nowMs: NOW });
  assert.equal(v.counts.hiddenDust, 2);
  assert.equal(v.counts.hiddenSmall, 1);
  assert.equal(v.counts.hiddenUntradable, 1);
  assert.deepEqual(
    v.table.map((it) => it.id),
    [hex('a')],
  );
  // `all=1&small=1` shows small and untradable rows, but dust only with dust=1
  const allSmall = buildOpportunities({ edgeRows: rows, filters: F({ all: '1', small: '1' }), nowMs: NOW });
  assert.deepEqual(allSmall.table.map((it) => it.id).sort(), [hex('a'), hex('d'), hex('e')].sort());
  assert.equal(allSmall.counts.hiddenDust, 2);
  const dust = buildOpportunities({ edgeRows: rows, filters: F({ dust: '1' }), nowMs: NOW });
  assert.equal(dust.counts.hiddenDust, 0);
  assert.equal(dust.counts.dust, 2);
  assert.deepEqual(
    dust.table
      .filter((it) => it.dust)
      .map((it) => it.id)
      .sort(),
    [hex('b'), hex('c')],
  );
  assert.equal(dust.best.id, hex('a')); // dust never headlines
  // the type filter scopes the count; a days chip too
  assert.equal(buildOpportunities({ edgeRows: rows, filters: F({ type: 'statistical' }), nowMs: NOW }).counts.hiddenDust, 0);
  assert.equal(buildOpportunities({ edgeRows: rows, filters: F({ days: '30' }), nowMs: NOW }).counts.hiddenDust, 0);
});

test('display strings come from the format module: chip text, hurdle links, empty headline', () => {
  assert.equal(aprText(-0.046), '−4.60%/yr');
  assert.equal(hurdleText(0.0235), '2.35%/yr');
  assert.equal(hurdleChipText({ kind: 'guaranteed', hurdle: 'below' }), 'below hurdle');
  assert.equal(hurdleChipText({ kind: 'guaranteed', hurdle: 'unknown' }), 'annualized unknown');
  assert.equal(hurdleChipText({ kind: 'guaranteed', hurdle: 'below', dust: true }), null);
  assert.equal(hurdleChipText({ kind: 'guaranteed', hurdle: 'meets' }), null);
  const { links, custom } = hurdleLinks({ type: 'guaranteed' }, 0.04);
  assert.deepEqual(
    links.map((l) => [l.label, l.href, l.on]),
    [
      ['0%/yr', '/?type=guaranteed&hurdle=0', false],
      ['2%/yr', '/?type=guaranteed&hurdle=2', false],
      ['4%/yr', '/?type=guaranteed', true],
      ['8%/yr', '/?type=guaranteed&hurdle=8', false],
    ],
  );
  assert.equal(custom, null);
  assert.equal(hurdleLinks({}, 0.065).custom, '6.5%/yr');
  const rows = [edgeRow('a', { net: 30.4, annualized: 0.0098 })];
  assert.equal(buildOpportunities({ edgeRows: rows, filters: F({}), nowMs: NOW }).emptyHeadline, 'Nothing above your 4%/yr hurdle right now');
  assert.equal(buildOpportunities({ edgeRows: [], filters: F({}), nowMs: NOW }).emptyHeadline, 'Nothing worth trading right now');
});
