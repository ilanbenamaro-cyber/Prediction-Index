// test/resolution-risk.test.js — PR 6.4: UMA resolution flags (core/edges/resolution.js) from the live gamma wording
// (test/fixtures/resolution/gamma-uma-live.json) through the poller, the structure, detection (reason order), the
// verify-edges replay (rule-versioned), calibration (disputed: no signal, closes with a reason), the record display (v2),
// the list read and the UI chip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolutionOf, worstResolution, RESOLUTION_RULE, RESOLUTION_FLAGS } from '../core/edges/resolution.js';
import { classifyEventStructure } from '../core/edges/structure.js';
import { detectEdges, REASON_ORDER } from '../core/edges/detect.js';
import { validateEdge } from '../core/edges/validate.js';
import { expectedReason, checkEdge, isResolutionRule } from '../lib/verify-edges-checks.mjs';
import { findCandidates } from '../core/calibration/candidates.js';
import { detectCalibration } from '../core/calibration/signal.js';
import { validateSignal } from '../core/calibration/validate.js';
import { ratingConfigOf } from '../core/calibration/category.js';
import { diffCalibration, CAL_CLOSE_REASONS } from '../lib/scan-run.mjs';
import { buildDisplay, viewFromDisplay, DISPLAY_VERSION } from '../lib/record-display.mjs';
import { checkDisplays } from '../lib/verify-scores-checks.mjs';
import { createPoller } from '../lib/ingest/poller.mjs';
import { resolutionFields, readOpportunitiesData, edgeListRowFromCurrent } from '../lib/opportunities-list-read.mjs';
import { edgeItem, calItem } from '../lib/opportunities-format.mjs';
import { resolutionChip, worstOf, resolutionWords } from '../lib/resolution-format.mjs';
import { rowOppLinks } from '../lib/market-opps-format.mjs';
import { fakeDb } from './helpers/fake-postgrest.mjs';
import LIVE from './fixtures/resolution/gamma-uma-live.json' with { type: 'json' };

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);

const NOW = new Date('2026-12-19T00:00:00Z');
const book = (price, size = 100) => ({ asks: [{ price: String(price), size: String(size) }] });
const zeroFee = () => () => 0;
const leg = (n, key, extra = {}) => ({
  marketId: `m${n}`,
  question: `Q${n}`,
  key,
  yesToken: `y${n}`,
  noToken: `n${n}`,
  endDate: '2027-03-31T00:00:00Z',
  ...extra,
});
const threshold = (r1, r2) => ({
  family: 'threshold',
  eventId: 'e2',
  direction: 'above',
  legs: [leg(1, 10, r1 ? { resolution: r1 } : {}), leg(2, 20, r2 ? { resolution: r2 } : {})],
});
const thrBooks = () =>
  new Map([
    ['y1', book(0.42)],
    ['n2', book(0.45)],
  ]);
const tokenFeeFn = new Map(['y1', 'n1', 'y2', 'n2'].map((t) => [t, () => 0]));

// ── the rule, on the live wording ──────────────────────────────────────────────────────────────────────────────
test('survey fixture: live tradable markets read as proposed / disputed / none; closed "resolved" is never a flag', () => {
  const got = LIVE.tradable.map((m) => resolutionOf(m));
  assert.deepEqual(got.filter(Boolean).sort(), ['disputed', 'disputed', 'disputed', 'proposed', 'proposed', 'proposed']);
  assert.equal(got.filter((x) => x === null).length, 2);
  for (const m of LIVE.tradable) {
    assert.ok(m.active === true && m.closed === false && m.acceptingOrders !== false, m.id);
    // the current status is the last entry of the served history (survey: 87/87 tradable flagged markets)
    const hist = JSON.parse(m.umaResolutionStatuses);
    if (m.umaResolutionStatus) assert.equal(hist[hist.length - 1], m.umaResolutionStatus, m.id);
    else assert.deepEqual(hist, [], m.id);
  }
  assert.equal(LIVE.closed[0].umaResolutionStatus, 'resolved');
  assert.equal(resolutionOf(LIVE.closed[0]), null);
});

test('resolutionOf: exact current status only; unknown, cased, history-only and junk values read as no flag', () => {
  assert.equal(resolutionOf({ umaResolutionStatus: 'proposed' }), 'proposed');
  assert.equal(resolutionOf({ umaResolutionStatus: 'disputed' }), 'disputed');
  for (const v of [undefined, null, '', 'resolved', 'Disputed', ' proposed', 'challenged', 1, {}])
    assert.equal(resolutionOf({ umaResolutionStatus: v }), null, String(v));
  assert.equal(resolutionOf({ umaResolutionStatuses: '["proposed","disputed"]' }), null, 'the history alone never flags');
  assert.equal(resolutionOf(null), null);
  assert.deepEqual(RESOLUTION_FLAGS, ['proposed', 'disputed']);
  assert.equal(worstResolution([null, 'proposed', undefined]), 'proposed');
  assert.equal(worstResolution(['proposed', 'disputed', 'proposed']), 'disputed');
  assert.equal(worstResolution([null, 'resolved']), null);
  assert.equal(worstResolution(undefined), null);
});

test('poller keeps umaResolutionStatus (multi-leg and slim events), never the history; the structure leg carries it', async () => {
  const mk = (m) => ({ ...m, description: 'd', resolutionSource: 'r', feesEnabled: false });
  const [p, d] = [LIVE.tradable.find((m) => resolutionOf(m) === 'proposed'), LIVE.tradable.find((m) => resolutionOf(m) === 'disputed')];
  const none = LIVE.tradable.find((m) => !m.umaResolutionStatus);
  const body = {
    events: [
      { id: 'multi', negRisk: false, markets: [mk(p), mk(none)] },
      { id: 'single', negRisk: false, markets: [mk(d)] },
    ],
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  const [multi, single] = await createPoller({ fetchImpl }).listUniverse();
  assert.equal(multi.markets[0].umaResolutionStatus, 'proposed');
  assert.equal('umaResolutionStatus' in multi.markets[1], false);
  assert.equal(single.markets[0].umaResolutionStatus, 'disputed');
  for (const m of [...multi.markets, ...single.markets]) assert.equal('umaResolutionStatuses' in m, false);

  // a threshold ladder whose high leg's resolution is disputed: the leg carries it, the other leg has no key
  const q = (k) => ({
    id: `t${k}`,
    question: `Will Bitcoin be above $${k},000 on March 31?`,
    description: 'Resolves Yes if above.',
    resolutionSource: 'x',
    active: true,
    closed: false,
    acceptingOrders: true,
    endDate: '2027-03-31T12:00:00Z',
    outcomes: '["Yes", "No"]',
    clobTokenIds: [`y${k}`, `n${k}`],
  });
  const s = classifyEventStructure({ id: 'ev', negRisk: false, markets: [q(100), { ...q(110), umaResolutionStatus: 'disputed' }] });
  assert.equal(s.family, 'threshold');
  assert.deepEqual(
    s.legs.map((l) => l.resolution ?? null),
    [null, 'disputed'],
  );
  assert.equal('resolution' in s.legs[0], false, 'omitted when not flagged (D15)');
});

// ── detection: reason order ─────────────────────────────────────────────────────────────────────────────────────
test('REASON_ORDER: resolution_disputed sits right after past_end_date (D28)', () => {
  assert.deepEqual(REASON_ORDER, ['fee_unknown', 'past_end_date', 'resolution_disputed', 'deadline_unverified', 'below_min_order', 'net_not_positive']);
});

test('proposed -> chip only: still tradable, legs and edge carry the flag, rule marker set, schema valid', () => {
  const [plain] = detectEdges(threshold(), thrBooks(), { feeFnOf: zeroFee, now: NOW });
  const [e] = detectEdges(threshold(null, 'proposed'), thrBooks(), { feeFnOf: zeroFee, now: NOW });
  assert.equal(e.tradable, true);
  assert.equal(e.reason, null);
  assert.equal(e.resolution, 'proposed');
  assert.deepEqual(
    e.legs.map((l) => l.resolution ?? null),
    [null, 'proposed'],
  );
  assert.equal(e.resolutionRule, RESOLUTION_RULE);
  assert.equal(e.id, plain.id, 'the flag is not part of the id');
  assert.equal(e.booksSha256, plain.booksSha256, 'nor of the books hash');
  assert.equal(e.net, plain.net);
  assert.equal('resolution' in plain, false);
  assert.equal(plain.resolutionRule, RESOLUTION_RULE);
  assert.deepEqual(validateEdge(e), { ok: true });
  assert.deepEqual(validateEdge(plain), { ok: true });
});

test('disputed -> untradable resolution_disputed (worst flag wins), schema valid', () => {
  const [e] = detectEdges(threshold('disputed', 'proposed'), thrBooks(), { feeFnOf: zeroFee, now: NOW });
  assert.equal(e.tradable, false);
  assert.equal(e.reason, 'resolution_disputed');
  assert.equal(e.resolution, 'disputed');
  assert.ok(e.net > 0, 'the books still lock in a profit: only the flag blocks it');
  assert.deepEqual(validateEdge(e), { ok: true });
  assert.equal(validateEdge({ ...e, resolution: 'resolved' }).ok, false, 'no invented flag');
  assert.equal(validateEdge({ ...e, resolutionRule: undefined }).ok, false, 'a flag needs the rule marker');
});

test('precedence: fee_unknown > past_end_date > resolution_disputed > deadline_unverified > below_min_order > net_not_positive', () => {
  const books = thrBooks();
  const dis = () => threshold(null, 'disputed');
  assert.equal(detectEdges(dis(), books, { feeFnOf: () => null, now: NOW })[0].reason, 'fee_unknown');
  const past = dis();
  past.legs.forEach((l) => {
    l.endDate = '2026-12-01T00:00:00Z';
  });
  assert.equal(detectEdges(past, books, { feeFnOf: zeroFee, now: NOW })[0].reason, 'past_end_date');
  // a deadline board without allow-list evidence: disputed beats deadline_unverified
  const dl = {
    family: 'deadline',
    eventId: 'e1',
    legs: [leg(1, 1, { endDate: '2027-03-31T00:00:00Z' }), leg(2, 2, { endDate: '2027-06-30T00:00:00Z', resolution: 'disputed' })],
  };
  const dlBooks = new Map([
    ['n1', book(0.42)],
    ['y2', book(0.45)],
  ]);
  assert.equal(detectEdges(dl, dlBooks, { feeFnOf: zeroFee, now: NOW })[0].reason, 'resolution_disputed');
  dl.legs[1] = leg(2, 2, { endDate: '2027-06-30T00:00:00Z' });
  assert.equal(detectEdges(dl, dlBooks, { feeFnOf: zeroFee, now: NOW })[0].reason, 'deadline_unverified');
  // disputed beats below_min_order and net_not_positive
  const small = new Map([
    ['y1', book(0.42, 1)],
    ['n2', { ...book(0.45, 1), min_order_size: '5' }],
  ]);
  assert.equal(detectEdges(dis(), small, { feeFnOf: zeroFee, now: NOW })[0].reason, 'resolution_disputed');
  const fee20 = () => (p) => 0.2 * p * (1 - p);
  assert.equal(detectEdges(dis(), books, { feeFnOf: fee20, now: NOW })[0].reason, 'resolution_disputed');
  assert.equal(detectEdges(threshold(), books, { feeFnOf: fee20, now: NOW })[0].reason, 'net_not_positive');
});

// ── verify-edges: rule-versioned replay ─────────────────────────────────────────────────────────────────────────
test('verify-edges: 6.4 rows replay under the new order; rows before the rule under the old order', () => {
  const [dis] = detectEdges(threshold(null, 'disputed'), thrBooks(), { feeFnOf: zeroFee, now: NOW });
  const [prop] = detectEdges(threshold('proposed'), thrBooks(), { feeFnOf: zeroFee, now: NOW });
  assert.equal(isResolutionRule(dis), true);
  assert.equal(expectedReason(dis), 'resolution_disputed');
  assert.deepEqual(checkEdge(dis, { tokenFeeFn }).failures, []);
  assert.deepEqual(checkEdge(prop, { tokenFeeFn }).failures, []);
  // a pre-6.4 row (no marker, no flags) replays under the old order, unchanged
  const { resolutionRule, resolution, ...oldTradable } = prop;
  oldTradable.legs = prop.legs.map(({ resolution: _r, ...l }) => l);
  assert.deepEqual(validateEdge(oldTradable), { ok: true });
  assert.equal(expectedReason(oldTradable), null);
  assert.deepEqual(checkEdge(oldTradable, { tokenFeeFn }).failures, []);
  // old order: a disputed leg is NOT a reason without the marker (the row predates the rule), so a deadline row stays
  // deadline_unverified under the old order and resolution_disputed under the new
  const dl = { family: 'deadline', eventId: 'e1', legs: [leg(1, 1), leg(2, 2, { endDate: '2027-06-30T00:00:00Z', resolution: 'disputed' })] };
  const [d] = detectEdges(
    dl,
    new Map([
      ['n1', book(0.42)],
      ['y2', book(0.45)],
    ]),
    { feeFnOf: zeroFee, now: NOW },
  );
  assert.equal(expectedReason(d), 'resolution_disputed');
  assert.equal(expectedReason({ ...d, resolutionRule: undefined }), 'deadline_unverified');
});

test('verify-edges: a tradable disputed row, a wrong edge-level flag and flags without the marker fail loudly', () => {
  const [dis] = detectEdges(threshold(null, 'disputed'), thrBooks(), { feeFnOf: zeroFee, now: NOW });
  const forged = { ...dis, tradable: true, reason: null };
  const f = checkEdge(forged, { tokenFeeFn }).failures.join(' | ');
  assert.match(f, /tradable with a disputed leg/);
  assert.match(f, /reason null != resolution_disputed/);
  const [prop] = detectEdges(threshold('proposed'), thrBooks(), { feeFnOf: zeroFee, now: NOW });
  assert.match(checkEdge({ ...prop, resolution: 'disputed' }, { tokenFeeFn }).failures.join(), /resolution disputed != the worst leg flag proposed/);
  const { resolutionRule, resolution, ...noMarker } = prop;
  assert.match(checkEdge(noMarker, { tokenFeeFn }).failures.join(), /resolution flags on a row without resolutionRule/);
});

// ── calibration ─────────────────────────────────────────────────────────────────────────────────────────────────
const CNOW = Date.parse('2026-12-01T12:00:00Z');
const END = new Date(CNOW + 7 * 86_400_000).toISOString();
const fee5 = (p) => 0.05 * p * (1 - p);
const LIVE_BINS = { 'sports|10|H2': { n: 500, k: 475, rate: 0.95, lo: 0.93, hi: 0.966, meanPrice: 0.91, direction: 'over' } };
const V1 = ratingConfigOf(null);
const mkt = (id, extra = {}) => ({
  id,
  question: `Q${id}`,
  endDate: END,
  outcomes: '["Yes", "No"]',
  volumeNum: 50_000,
  clobTokenIds: [`y${id}`, `n${id}`],
  bestAsk: 0.9,
  bestBid: 0.89,
  feesEnabled: true,
  feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true },
  ...extra,
});
const copts = { now: CNOW, feeFnOfMarket: (m) => (m.feeSchedule ? fee5 : null), feeIndexOf: (m) => (m.feeSchedule ? 0 : null) };

test('calibration: a disputed market is never a candidate (listed in disputed); a proposed one carries the flag', () => {
  const r = findCandidates(
    [
      {
        id: 'e',
        tags: ['Sports'],
        markets: [
          mkt('ok'),
          mkt('prop', { umaResolutionStatus: 'proposed' }),
          mkt('dis', { umaResolutionStatus: 'disputed' }),
          mkt('disNoFee', { umaResolutionStatus: 'disputed', feeSchedule: undefined }), // ineligible anyway: not listed
        ],
      },
    ],
    LIVE_BINS,
    copts,
    V1,
  );
  assert.deepEqual(r.candidates.map((c) => c.marketId).sort(), ['ok', 'prop']);
  assert.deepEqual(r.disputed, ['dis']);
  assert.equal(r.candidates.find((c) => c.marketId === 'prop').resolution, 'proposed');
  assert.equal('resolution' in r.candidates.find((c) => c.marketId === 'ok'), false);
});

test('calibration: detectCalibration -> proposed signal carries the flag and validates; disputed -> no signal', () => {
  const cand = {
    marketId: 's1',
    eventId: 'single',
    question: 'Qs1',
    endDate: END,
    category: 'sports',
    volume: 50_000,
    outcomes: '["Yes", "No"]',
    yesToken: 'ys1',
    noToken: 'ns1',
    fee: 0,
  };
  const books = new Map([['ys1', { asks: [{ price: '0.9', size: '100' }] }]]);
  const o = { liveBins: LIVE_BINS, binsVersion: 'bv1', now: CNOW, feeFnOf: () => fee5 };
  const [plain] = detectCalibration(cand, books, o, V1);
  assert.ok(plain, 'fixture yields a signal');
  assert.equal('resolution' in plain, false);
  const [sig] = detectCalibration({ ...cand, resolution: 'proposed' }, books, o, V1);
  assert.equal(sig.resolution, 'proposed');
  assert.equal(sig.id, plain.id);
  assert.deepEqual(validateSignal(sig), { ok: true });
  assert.equal(validateSignal({ ...sig, resolution: 'disputed' }).ok, false, 'a disputed market never has a signal');
  assert.deepEqual(detectCalibration({ ...cand, resolution: 'disputed' }, books, o, V1), []);
});

test('scan: an open signal on a disputed market closes with reason resolution_disputed (wins over the bin reasons)', () => {
  assert.ok(CAL_CLOSE_REASONS.includes('resolution_disputed'));
  const s = (id, marketId, binKey = 'sports|10|H2') => ({ id, marketId, binKey, binsVersion: 'v1', shares: 10, netPerShare: 0.05 });
  const prev = new Map([
    ['a', { edge: s('a', 'ma'), logged: s('a', 'ma') }],
    ['b', { edge: s('b', 'mb'), logged: s('b', 'mb') }],
    ['c', { edge: s('c', 'mc', 'sports|2|H2'), logged: s('c', 'mc', 'sports|2|H2') }],
  ]);
  prev.graceColumns = false;
  const { closeReasons } = diffCalibration(prev, new Map(), LIVE_BINS, undefined, ['ma', 'mc']);
  assert.equal(closeReasons.get('a'), 'resolution_disputed');
  assert.equal(closeReasons.get('b'), 'no_longer_qualifies');
  assert.equal(closeReasons.get('c'), 'resolution_disputed', 'even when its bin is gone');
  assert.equal(diffCalibration(prev, new Map(), LIVE_BINS).closeReasons.get('a'), 'no_longer_qualifies', 'no disputed list (old universe) = old reasons');
});

// ── record display ──────────────────────────────────────────────────────────────────────────────────────────────
test('record display v2 carries the flag; a v1 row is rebuilt at v1 (gate passes); the page view reads it', () => {
  assert.equal(DISPLAY_VERSION, 2);
  const score = { id: 7, kind: 'edge', signal_id: 'e', basis: 'qualified', event_seq: 3, legs: [{ closedTime: '2026-12-10 12:00:00+00' }] };
  const payload = { eventTitle: 'T', family: 'threshold', booksSha256: 'ab'.repeat(32), legs: [{ question: 'Q?' }], resolution: 'proposed' };
  const v2 = buildDisplay(score, payload);
  assert.equal(v2.v, 2);
  assert.equal(v2.resolution, 'proposed');
  assert.equal(viewFromDisplay('edge', v2).payload.resolution, 'proposed');
  const v1 = buildDisplay(score, payload, 1);
  assert.equal(v1.v, 1);
  assert.equal('resolution' in v1, false);
  assert.equal('resolution' in buildDisplay(score, { ...payload, resolution: undefined }), false, 'omitted when absent');
  // the gate rebuilds each stored row at its own version
  const ok = checkDisplays([score], new Map([[7, v1]]), () => payload);
  assert.deepEqual(ok.failures, []);
  assert.deepEqual(checkDisplays([score], new Map([[7, v2]]), () => payload).failures, []);
  assert.equal(checkDisplays([score], new Map([[7, { ...v2, resolution: 'disputed' }]]), () => payload).failures.length, 1);
  const cal = buildDisplay({ kind: 'calibration', legs: [{ side: 'NO', won: true }] }, { question: 'Q', marketId: 'm', resolution: 'proposed' });
  assert.equal(cal.resolution, 'proposed');
});

// ── list read + view models ─────────────────────────────────────────────────────────────────────────────────────
test('list read: only flagged rows are read for flags; rows and items carry them; unflagged rows unchanged', async () => {
  const fresh = new Date(Date.now() - 5_000).toISOString();
  const [prop] = detectEdges(threshold(null, 'proposed'), thrBooks(), { feeFnOf: zeroFee, now: Date.parse(fresh) });
  const [plain] = detectEdges({ ...threshold(), eventId: 'e3' }, thrBooks(), { feeFnOf: zeroFee, now: Date.parse(fresh) });
  assert.deepEqual(resolutionFields(prop), { resolution: 'proposed', leg_resolution: [null, 'proposed'] });
  assert.deepEqual(resolutionFields(plain), {});
  assert.deepEqual(resolutionFields({ resolution: 'proposed' }), { resolution: 'proposed' });
  const cur = (e) => ({ id: e.id, edge: e, first_seen_at: fresh, updated_at: fresh, absent_scans: 0 });
  const db = fakeDb(
    {
      edges_current: [cur(prop), cur(plain)],
      calibration_current: [{ id: 'c1', signal: { id: 'c1', resolution: 'proposed' }, first_seen_at: fresh, updated_at: fresh, absent_scans: 0 }],
      edge_events: [],
      calibration_events: [],
      calibration_bins: [],
    },
    { missing: ['edges_list', 'calibration_list'] },
  );
  const d = await readOpportunitiesData(db, { log: () => {} });
  const byId = new Map(d.edgeRows.map((r) => [r.edge.id, r]));
  assert.equal(byId.get(prop.id).resolution, 'proposed');
  assert.deepEqual(byId.get(prop.id).leg_resolution, [null, 'proposed']);
  assert.equal('resolution' in byId.get(plain.id), false);
  assert.equal(d.calRows[0].resolution, 'proposed');
  const flagReads = db.log.filter((q) => /resolution/.test(q.cols ?? ''));
  assert.equal(flagReads.length, 2);
  for (const q of flagReads)
    assert.ok(
      q.desc.some((x) => x[0] === 'not'),
      'filtered to flagged rows in SQL',
    );
  const it = edgeItem(byId.get(prop.id));
  assert.equal(it.resolution, 'proposed');
  assert.deepEqual(
    it.legs.map((l) => l.resolution ?? null),
    [null, 'proposed'],
  );
  const plainItem = edgeItem(edgeListRowFromCurrent(cur(plain)));
  assert.equal('resolution' in plainItem, false);
  assert.ok(plainItem.legs.every((l) => !('resolution' in l)));
  const sig = calItem({
    signal: { id: 'c1', marketId: 'm', side: 'NO', ask: 0.9, bin: { rate: 0.05, lo: 0.03, hi: 0.07 }, evPerShare: 0.01, shares: 10, computedAt: fresh },
    resolution: 'proposed',
  });
  assert.equal(sig.resolution, 'proposed');
  assert.equal(sig.legs[0].resolution, 'proposed');
});

test('chip words and market-table row links', () => {
  assert.deepEqual(resolutionChip('proposed'), {
    status: 'proposed',
    text: 'Resolution proposed',
    title: resolutionChip('proposed').title,
    field: 'resolution-proposed',
  });
  assert.equal(resolutionChip('disputed').text, 'Resolution disputed');
  assert.match(resolutionChip('disputed').title, /never guaranteed/);
  for (const v of [null, undefined, 'resolved', 'Proposed']) assert.equal(resolutionChip(v), null);
  assert.equal(worstOf(['proposed', null, 'disputed']), 'disputed');
  assert.equal(resolutionWords('proposed'), 'resolution proposed');
  const items = [{ kind: 'statistical', key: 'c:1', trade: 'NO @ 0.900', legs: [{ side: 'NO', question: 'Will X happen?', resolution: 'proposed' }] }];
  const { byRow } = rowOppLinks([{ key: 'r1', label: 'Will X happen?' }], items);
  assert.equal(byRow.r1[0].res, 'proposed');
  assert.match(byRow.r1[0].title, /resolution proposed$/);
});

test('UI: ResolutionChip, LegList and RowOppChips render the neutral chip; nothing for unflagged values', async () => {
  const { ResolutionChip } = await import('../components/ui/StateChip.tsx');
  const { LegList } = await import('../components/ui/LegList.tsx');
  const { RowOppChips } = await import('../components/market/RowOppChips.tsx');
  const html = renderToStaticMarkup(createElement(ResolutionChip, { status: 'disputed' }));
  assert.match(html, /class="state-chip"/);
  assert.match(html, /data-field="resolution-disputed"/);
  assert.match(html, /data-state="risk"/);
  assert.match(html, /Resolution disputed/);
  assert.match(html, /title="A proposed outcome was disputed/);
  assert.equal(renderToStaticMarkup(createElement(ResolutionChip, { status: 'resolved' })), '');
  assert.equal(renderToStaticMarkup(createElement(ResolutionChip, { status: undefined })), '');
  const row = { key: 'k', n: 1, side: 'YES', question: 'Q?', marketId: 'm1', ask: '0.420', href: null };
  const legs = renderToStaticMarkup(createElement(LegList, { legs: [row, { ...row, key: 'k2', n: 2, resolution: 'proposed' }] }));
  assert.equal((legs.match(/data-field="resolution-proposed"/g) ?? []).length, 1);
  const chips = renderToStaticMarkup(createElement(RowOppChips, { chips: [{ key: 'c:1', kind: 'statistical', href: '/x', title: 't', res: 'proposed' }] }));
  assert.match(chips, /data-field="resolution-proposed"/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(RowOppChips, { chips: [{ key: 'c:1', kind: 'statistical', href: '/x', title: 't' }] })), /state-chip/);
});
