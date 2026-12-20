// test/opportunities-format.test.js — the Opportunities page view model (D31 overhaul).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOppParams, oppHref, buildOpportunities, edgeItem, calItem, forEvent, binsSummary, FLICKER_REOPENS } from '../lib/opportunities-format.mjs';
import { edgeListRowFromCurrent } from '../lib/opportunities-list-read.mjs';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const fresh = new Date(NOW - 30_000).toISOString();
const hex = (c) => c.repeat(16);
// an edges_current row; the page reads the edges_list shape (booksUsed reduced to leg_asks, migration 0023)
const edgeCurRow = (c, o = {}) => ({
  id: hex(c),
  first_seen_at: new Date(NOW - 3 * 3_600_000).toISOString(),
  edge: {
    id: hex(c), family: 'threshold', eventId: 'e1', eventSlug: 'btc-above', eventTitle: 'BTC above ___ on Dec 31?',
    legs: [{ marketId: 'm1', token: 't1', side: 'YES', question: 'BTC above $110k on Dec 31?', slug: 'btc-110k' },
           { marketId: 'm2', token: 't2', side: 'NO', question: 'BTC above $115k on Dec 31?', slug: 'btc-115k' }],
    booksUsed: [[{ price: 0.71, size: 100 }], [{ price: 0.274, size: 100 }]],
    shares: 100, perShareCost: 0.984, net: 1.4, netPerShare: 0.014, annualized: 0.88, daysToResolution: 30,
    tradable: true, reason: null, computedAt: fresh, ...o,
  },
});
const edgeRow = (c, o = {}) => edgeListRowFromCurrent(edgeCurRow(c, o));
const calRow = (c, o = {}) => ({
  first_seen_at: fresh,
  signal: {
    id: hex(c), marketId: 'mc', question: 'Lakers win?', eventSlug: 'nba-lal', slug: 'lal', side: 'NO', ask: 0.11,
    bin: { n: 1840, rate: 0.19, lo: 0.16, hi: 0.22 }, binKey: 'sports|1|H1', binsVersion: 'bv',
    evPerShare: 0.056, shares: 100, perShareCost: 0.11, daysToEnd: 2, tradable: true, reason: null, computedAt: fresh, ...o,
  },
});

test('params: dust floor by default, chips, strict open key', () => {
  assert.deepEqual(parseOppParams({}), { type: 'all', includeUntradable: false, showDust: false, hurdleApr: 0.04, open: null, minUsd: 1 });
  assert.equal(parseOppParams({ small: '1' }).minUsd, undefined);
  assert.equal(parseOppParams({ min: '5' }).minUsd, 5);
  assert.equal(parseOppParams({ type: 'statistical' }).type, 'statistical');
  assert.equal(parseOppParams({ type: 'bogus' }).type, 'all');
  assert.equal(parseOppParams({ days: '30' }).withinDays, 30);
  assert.equal(parseOppParams({ open: `e:${hex('a')}` }).open, `e:${hex('a')}`);
  assert.equal(parseOppParams({ open: 'e:../../x' }).open, null);
  assert.equal(oppHref({ type: 'guaranteed', min: '5' }, { open: `e:${hex('a')}` }), `/?type=guaranteed&min=5&open=e%3A${hex('a')}`);
  assert.equal(oppHref({}, { type: 'all' }), '/');
});

test('guaranteed and statistical stay separate; best is a single guaranteed edge, never a total', () => {
  const v = buildOpportunities({
    edgeRows: [edgeRow('a', { net: 25.4 }), edgeRow('b', { net: 29.4 }), edgeRow('c', { net: 3.1 }), edgeRow('d', { net: 0.02 })],
    calRows: [calRow('e')], filters: parseOppParams({}), nowMs: NOW,
  });
  assert.equal(v.best.valueUsd, 29.4);
  assert.deepEqual(v.guaranteedCards.map((it) => it.valueUsd), [29.4, 25.4, 3.1]);
  assert.deepEqual(v.statisticalCards.map((it) => it.kind), ['statistical']);
  assert.ok(Math.abs(v.statisticalCards[0].valueUsd - 5.6) < 1e-9);
  assert.deepEqual(v.table.map((it) => it.kind), ['guaranteed', 'guaranteed', 'guaranteed', 'statistical']); // grouped, not ranked across kinds
  assert.equal(v.counts.hiddenSmall, 1); // the $0.02 edge
  assert.equal(v.scan.live, true);
});

test('type filter, min chip, days chip, untradable toggle', () => {
  const rows = [edgeRow('a', { net: 6 }), edgeRow('b', { net: 2, daysToResolution: 90 }), edgeRow('c', { net: 9, tradable: false, reason: 'below_min_order' })];
  const base = { edgeRows: rows, calRows: [calRow('e')], nowMs: NOW };
  assert.equal(buildOpportunities({ ...base, filters: parseOppParams({ type: 'guaranteed' }) }).statisticalCards.length, 0);
  assert.equal(buildOpportunities({ ...base, filters: parseOppParams({ type: 'statistical' }) }).guaranteedCards.length, 0);
  assert.deepEqual(buildOpportunities({ ...base, filters: parseOppParams({ min: '5' }) }).guaranteedCards.map((it) => it.id), [hex('a')]);
  assert.deepEqual(buildOpportunities({ ...base, filters: parseOppParams({ days: '30' }) }).guaranteedCards.map((it) => it.id), [hex('a')]);
  const all = buildOpportunities({ ...base, filters: parseOppParams({ all: '1' }) });
  assert.deepEqual(all.guaranteedCards.map((it) => it.id), [hex('a'), hex('b'), hex('c')]); // tradable first
  assert.equal(all.best.id, hex('a')); // best is the best TRADABLE edge
  assert.equal(buildOpportunities({ ...base, filters: parseOppParams({}) }).counts.hiddenUntradable, 1);
});

test('stale quotes are never tradable; scan heartbeat goes red', () => {
  const old = new Date(NOW - 10 * 60_000).toISOString();
  const v = buildOpportunities({ edgeRows: [edgeRow('a', { net: 30, computedAt: old })], filters: parseOppParams({}), nowMs: NOW });
  assert.equal(v.guaranteedCards.length, 0);
  assert.equal(v.best, null);
  assert.equal(v.scan.live, false);
  assert.match(v.scan.banner, /stale/);
});

test('stability: opened events in 24 h decide steady vs flickering; open-for from first_seen_at', () => {
  const r = edgeRow('a');
  assert.equal(edgeItem(r, { opened24h: new Map([[hex('a'), FLICKER_REOPENS]]), nowMs: NOW }).stability.label, 'flickering');
  const s = edgeItem(r, { opened24h: new Map([[hex('a'), 1]]), nowMs: NOW }).stability;
  assert.deepEqual(s, { label: 'steady', reopens: 1, openForMin: 180 });
});

test('cards carry legs with asks and Polymarket links; calibration shows the side view of its bin', () => {
  const it = edgeItem(edgeRow('a'), { nowMs: NOW });
  assert.deepEqual(it.legs.map((l) => [l.side, l.ask, l.url]), [
    ['YES', 0.71, 'https://polymarket.com/event/btc-above/btc-110k'], ['NO', 0.274, 'https://polymarket.com/event/btc-above/btc-115k']]);
  assert.equal(it.title, 'BTC above $110k–$115k on Dec 31?'); // VX P1-14: the blank filled from the legs
  assert.equal(it.eventSlug, 'btc-above');
  const c = calItem(calRow('e'), { nowMs: NOW });
  assert.ok(Math.abs(c.bin.rate - 0.81) < 1e-9 && Math.abs(c.bin.lo - 0.78) < 1e-9 && Math.abs(c.bin.hi - 0.84) < 1e-9);
  assert.equal(c.url, 'https://polymarket.com/event/nba-lal/lal');
  assert.equal(c.href, '/calibration/mc');
});

test('drawer lookup finds any item by key, even one filtered out of the list', () => {
  const v = buildOpportunities({ edgeRows: [edgeRow('d', { net: 0.02 })], filters: parseOppParams({ open: `e:${hex('d')}` }), nowMs: NOW });
  assert.equal(v.guaranteedCards.length, 0);
  assert.equal(v.openItem.id, hex('d'));
});

test('market-page box and bins summary', () => {
  const v = buildOpportunities({ edgeRows: [edgeRow('a', { net: 5 }), edgeRow('b', { net: 5, eventSlug: 'other' })], calRows: [calRow('e')], filters: parseOppParams({ small: '1' }), nowMs: NOW });
  assert.deepEqual(forEvent(v, 'btc-above').map((it) => it.id), [hex('a')]);
  assert.deepEqual(forEvent(v, null), []);
  assert.deepEqual(binsSummary([{ status: 'live' }, { status: 'collecting' }, { status: 'collecting' }]), { live: 1, collecting: 2, unconfirmed: 0 });
});

test('review fixes: best ignores type/days chips; unknown scan state with no open edges; untradable count respects other filters', () => {
  const rows = [edgeRow('a', { net: 12 }), edgeRow('b', { net: 4, tradable: false, reason: 'below_min_order', daysToResolution: 90 })];
  const stat = buildOpportunities({ edgeRows: rows, calRows: [calRow('e')], filters: parseOppParams({ type: 'statistical' }), nowMs: NOW });
  assert.equal(stat.best.valueUsd, 12); // a real $12 edge exists: the headline must not say "nothing"
  assert.equal(stat.guaranteedCards.length, 0);
  const days = buildOpportunities({ edgeRows: rows, filters: parseOppParams({ days: '10' }), nowMs: NOW });
  // days chip: edge 'a' (30 days) is filtered from the list but is still the best edge overall
  assert.equal(days.best.valueUsd, 12);
  assert.equal(buildOpportunities({ edgeRows: rows, filters: parseOppParams({ days: '30' }), nowMs: NOW }).counts.hiddenUntradable, 0); // 'b' is excluded by days anyway
  const none = buildOpportunities({ edgeRows: [], filters: parseOppParams({}), nowMs: NOW, lastEventAt: new Date(NOW - 120_000).toISOString() });
  assert.equal(none.scan.state, 'unknown');
  assert.equal(none.scan.banner, null);
  assert.equal(none.scan.lastChangeSec, 120);
  const dust = buildOpportunities({ edgeRows: [edgeRow('d', { net: 0.5 })], filters: parseOppParams({ small: '1' }), nowMs: NOW });
  assert.equal(dust.best, null); // the headline never celebrates dust, even when dust is shown
});
