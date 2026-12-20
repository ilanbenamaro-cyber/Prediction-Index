// test/fixtures/gallery/index.mjs — fixture view models for the UI gallery (/dev/gallery, PR 5.0). Pure: no DB, no
// network, no env. Each builder returns exactly the props a presentational component takes, so the gallery renders
// the real components on fixture data.
//   • guaranteed edges are priced by core's own detector (core/edges/detect.js detectEdges) on fixed order books, so
//     every edge number is internally consistent (fees, top-up shares, net) and the books hash is real;
//   • market records are the generated market-records.json (scripts/dev/gallery-fixtures.mjs, from the captured live
//     fixtures in test/fixtures);
//   • the track record is the seeded record world of the /track-record read tests (test/helpers/record-fixture.mjs).
// Builders take `nowMs` where a view judges freshness, so "scanned 20 s ago" stays true whenever the gallery renders.
// Every title is a fixture: nothing here is live market data.
import { detectEdges } from '../../../core/edges/detect.js';
import { feeFnFromSchedule } from '../../../lib/ingest/fees.mjs';
import { edgeListRowFromCurrent, resolutionFields } from '../../../lib/opportunities-list-read.mjs';
import { buildOpportunities, parseOppParams } from '../../../lib/opportunities-format.mjs';
import { buildTrackRecord, trackRecordPage } from '../../../lib/record-format.mjs';
import { buildHistory, narrativeBitsOf } from '../../../lib/detail-data.mjs';
import { recordWorld, logsOf } from '../../helpers/record-fixture.mjs';
import MARKET_RECORDS from './market-records.json' with { type: 'json' };
import { railQuote } from '../../../lib/rail-quote.mjs';
import { volumeEdgeRows, volumeCalRows, volumeEdges, volumeSignalRecords } from './volume.mjs';

export const FIXTURE_NOTE = 'Fixture data from test/fixtures: not live markets, no database, no sign-in.';

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const FEE = feeFnFromSchedule({ feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } });
const asks = (levels) => ({ asks: levels.map(([p, s]) => ({ price: String(p), size: String(s) })) });

/** Two threshold boards and one deadline board, each with one YES-low + NO-high pair. */
function boards(nowMs) {
  const end = (days) => iso(nowMs + days * DAY);
  // `resolution` (PR 6.4): the leg market's UMA state as the universe carries it (gamma umaResolutionStatus)
  const leg = (marketId, question, key, slug, days, resolution) => ({ marketId, question, key, yesToken: `y-${marketId}`, noToken: `n-${marketId}`, endDate: end(days), slug, ...(resolution ? { resolution } : {}) });
  return [
    {
      structure: {
        family: 'threshold', direction: 'above', eventId: 'gx-btc-mar', eventSlug: 'gallery-bitcoin-above-on-march-31',
        eventTitle: 'Bitcoin above ___ on March 31?',
        legs: [leg('g101', 'Bitcoin above $110,000 on March 31?', 110000, 'bitcoin-above-110k-mar-31', 102),
          leg('g102', 'Bitcoin above $115,000 on March 31?', 115000, 'bitcoin-above-115k-mar-31', 102, 'proposed')], // PR 6.4 chip
      },
      books: new Map([['y-g101', asks([[0.85, 1400], [0.855, 900]])], ['n-g102', asks([[0.098, 1500], [0.1, 700]])]]),
    },
    {
      structure: {
        family: 'threshold', direction: 'above', eventId: 'gx-eth-jan', eventSlug: 'gallery-ethereum-above-on-january-16',
        eventTitle: 'Ethereum above ___ on January 16?',
        legs: [leg('g201', 'Ethereum above $3,600 on January 16?', 3600, 'ethereum-above-3600-jan-16', 28),
          leg('g202', 'Ethereum above $3,800 on January 16?', 3800, 'ethereum-above-3800-jan-16', 28)],
      },
      books: new Map([['y-g201', asks([[0.58, 2600]])], ['n-g202', asks([[0.36, 2400]])]]),
    },
    {
      structure: {
        family: 'threshold', direction: 'above', eventId: 'gx-gold-feb', eventSlug: 'gallery-gold-above-on-february-27',
        eventTitle: 'Gold above ___ on February 27?',
        legs: [leg('g301', 'Gold above $4,200 on February 27?', 4200, 'gold-above-4200-feb-27', 70),
          leg('g302', 'Gold above $4,300 on February 27?', 4300, 'gold-above-4300-feb-27', 70)],
      },
      books: new Map([['y-g301', asks([[0.888, 200]])], ['n-g302', asks([[0.098, 100]])]]),
    },
    {
      // tradable but locked for over a year: below the default 4%/yr hurdle (R7), so it shows the "below hurdle" chip
      structure: {
        family: 'threshold', direction: 'above', eventId: 'gx-btc-2027', eventSlug: 'gallery-bitcoin-above-end-of-2027',
        eventTitle: 'Bitcoin above ___ at the end of 2027?',
        legs: [leg('g401', 'Bitcoin above $100,000 at the end of 2027?', 100000, 'bitcoin-above-100k-2027', 380),
          leg('g402', 'Bitcoin above $105,000 at the end of 2027?', 105000, 'bitcoin-above-105k-2027', 380)],
      },
      books: new Map([['y-g401', asks([[0.87, 900]])], ['n-g402', asks([[0.098, 1000]])]]),
    },
    {
      // PR 6.4: one leg's UMA resolution is disputed, so the edge is untradable (reason resolution_disputed) even though
      // its books lock in a profit; listed with "Show untradable" (opportunities/all)
      structure: {
        family: 'threshold', direction: 'above', eventId: 'gx-sol-feb', eventSlug: 'gallery-solana-above-on-february-6',
        eventTitle: 'Solana above ___ on February 6?',
        legs: [leg('g501', 'Solana above $200 on February 6?', 200, 'solana-above-200-feb-6', 49, 'disputed'),
          leg('g502', 'Solana above $220 on February 6?', 220, 'solana-above-220-feb-6', 49)],
      },
      books: new Map([['y-g501', asks([[0.6, 1200]])], ['n-g502', asks([[0.35, 1100]])]]),
    },
  ];
}

/** Guaranteed edges priced by core (validated shape; the gold pair is untradable: fees exceed it, i.e. dust). */
export function galleryEdges(nowMs) {
  const computed = iso(nowMs - 20_000);
  return boards(nowMs).flatMap(({ structure, books }) =>
    detectEdges(structure, books, { feeFnOf: () => FEE, now: Date.parse(computed) }));
}

// Statistical signals. Money fields follow core's worst-of-two fee rule (core/calibration/signal.js): with the side's
// resolved rate r, cost c and fee f per share, EV in USDC = r − c − f, EV with the fee taken in shares = r − c, and the
// signal carries the smaller. buyShares tops the order up so the held shares survive a fee taken in shares.
// The four crypto signals (two events) share one driver, so they form one exposure group (DQ P1-4).
const SIGNALS = [
  { c: 'a', q: 'Will the SEC approve a spot SOL ETF by January 31?', ev: 'gallery-sol-etf', et: 'SOL ETF approved by January 31?', side: 'NO', ask: 0.913, bin: { n: 1840, rate: 0.03, lo: 0.02, hi: 0.04 }, binKey: 'crypto|9|H2', shares: 1000, perShareCost: 0.917, fee: 0.004, daysToEnd: 9, resolution: 'proposed' },
  { c: 'd', q: 'Will the SEC approve a spot XRP ETF by January 31?', ev: 'gallery-sol-etf', et: 'SOL ETF approved by January 31?', side: 'NO', ask: 0.921, bin: { n: 1840, rate: 0.03, lo: 0.02, hi: 0.04 }, binKey: 'crypto|9|H2', shares: 640, perShareCost: 0.924, fee: 0.0037, daysToEnd: 9 },
  { c: 'e', q: 'Will Ethereum hit $5,000 by January 15?', ev: 'gallery-eth-5k', et: 'Ethereum hits ___ by January 15?', side: 'NO', ask: 0.902, bin: { n: 2015, rate: 0.041, lo: 0.031, hi: 0.052 }, binKey: 'crypto|9|H2', shares: 380, perShareCost: 0.905, fee: 0.0044, daysToEnd: 11 },
  { c: 'f', q: 'Will Ethereum hit $5,500 by January 15?', ev: 'gallery-eth-5k', et: 'Ethereum hits ___ by January 15?', side: 'NO', ask: 0.934, bin: { n: 1702, rate: 0.022, lo: 0.014, hi: 0.031 }, binKey: 'crypto|10|H2', shares: 510, perShareCost: 0.936, fee: 0.0031, daysToEnd: 11 },
  { c: 'b', q: 'Will Arsenal win on December 28?', ev: 'gallery-arsenal-dec-28', et: 'Arsenal vs Brentford', side: 'NO', ask: 0.962, bin: { n: 2210, rate: 0.012, lo: 0.007, hi: 0.019 }, binKey: 'sports|11|H1', shares: 820, perShareCost: 0.966, fee: 0.0018, daysToEnd: 2 },
  { c: 'c', q: 'Will the 10-year yield close above 5% on December 31?', ev: 'gallery-10y-yield', et: '10-year yield above 5% on December 31?', side: 'NO', ask: 0.874, bin: { n: 960, rate: 0.07, lo: 0.051, hi: 0.093 }, binKey: 'economy|8|H2', shares: 460, perShareCost: 0.879, fee: 0.0055, daysToEnd: 12 },
];

const r6 = (x) => Math.round(x * 1e6) / 1e6;

/** A signal row as the scan stores it, money fields derived from the fixture's rate, cost and fee. */
function signalOf(s, computedAt) {
  const rate = s.side === 'NO' ? 1 - s.bin.rate : s.bin.rate;
  const bound = s.side === 'NO' ? 1 - s.bin.hi : s.bin.lo;
  const evUsdcFee = r6(rate - s.perShareCost - s.fee);
  const evShareFee = r6(rate - s.perShareCost);
  const buyShares = r6(s.shares / (1 - s.fee / s.ask));
  return {
    id: s.c.repeat(16), marketId: `gal-${s.c}`, question: s.q, eventSlug: s.ev, eventTitle: s.et, slug: `${s.ev}-m`,
    side: s.side, ask: s.ask, bin: s.bin, binKey: s.binKey, binsVersion: 'g7', shares: s.shares, perShareCost: s.perShareCost,
    perShareFee: s.fee, evPerShare: Math.min(evUsdcFee, evShareFee), evUsdcFee, evShareFee, edgeAtBound: r6(bound - s.perShareCost - s.fee),
    feeModel: 'worst_of_two_topup', buyShares, booksUsed: [[{ price: s.ask, size: r6(buyShares * 0.6) }, { price: r6(s.ask + 0.004), size: r6(buyShares * 0.4) }]],
    booksSha256: s.c.repeat(64), daysToEnd: s.daysToEnd, minOrderShares: 5, tradable: true, reason: null, computedAt,
    ...(s.resolution ? { resolution: s.resolution } : {}), // PR 6.4: UMA proposal running (chip only)
  };
}

function calRows(nowMs) {
  const fresh = iso(nowMs - 25_000);
  // as the list read returns them: the flag of a flagged signal rides on the row (lib/opportunities-list-read.mjs)
  return SIGNALS.map((s) => {
    const signal = signalOf(s, fresh);
    return { first_seen_at: iso(nowMs - 3 * 3_600_000), signal, ...resolutionFields(signal) };
  });
}

function edgeRows(nowMs) {
  return galleryEdges(nowMs).map((edge) => edgeListRowFromCurrent({ id: edge.id, first_seen_at: iso(nowMs - 2 * 3_600_000), edge }));
}

/** Opportunities home (HomeView props). `sp` = the URL search params the view reads (filters, ?open=). */
export function homeFixture(nowMs, sp = {}) {
  const f = parseOppParams(sp);
  const v = buildOpportunities({ edgeRows: edgeRows(nowMs), calRows: calRows(nowMs), filters: f, nowMs });
  return { data: { bins: { live: 3, collecting: 40, unconfirmed: 7 } }, v, f, sp };
}

/** The Opportunities home at prod volume (20 edges, 130 signals; ./volume.mjs), for HTML-weight and height checks. */
export function volumeHomeFixture(nowMs, sp = {}) {
  const f = parseOppParams(sp);
  const v = buildOpportunities({ edgeRows: volumeEdgeRows(nowMs), calRows: volumeCalRows(nowMs), filters: f, nowMs });
  return { data: { bins: { live: 9, collecting: 52, unconfirmed: 11 } }, v, f, sp };
}

/** An edge's event log, newest first: open now (opened 2 h ago, resized 40 min ago) and two earlier spells this
 *  week, logged at a smaller net per share (fixture states: only the net differs from the current edge). */
function edgeEvents(edge, nowMs) {
  const at = (h) => iso(nowMs - h * 3_600_000);
  const was = (k) => ({ ...edge, netPerShare: Math.round(edge.netPerShare * k * 1e6) / 1e6 });
  return [
    { seq: 6, kind: 'resized', at: iso(nowMs - 40 * 60_000), edge },
    { seq: 5, kind: 'opened', at: at(2), edge },
    { seq: 4, kind: 'closed', at: at(52), edge: was(0.6) },
    { seq: 3, kind: 'opened', at: at(61), edge: was(0.6) },
    { seq: 2, kind: 'closed', at: at(118), edge: was(0.8) },
    { seq: 1, kind: 'opened', at: at(131), edge: was(0.8) },
  ];
}

/** The first tradable guaranteed edge (the fixture books guarantee one). */
function tradableEdge(nowMs) {
  const edge = galleryEdges(nowMs).find((e) => e.tradable);
  if (!edge) throw new Error('gallery fixtures: no tradable edge (check the fixture books)');
  return edge;
}

/** Drawer data (readDrawer's shape) for the first tradable edge, and its list item key. */
export function drawerFixture(nowMs) {
  const edge = tradableEdge(nowMs);
  return {
    key: `e:${edge.id}`,
    drawer: { kind: 'guaranteed', edge, current: true, firstSeenAt: iso(nowMs - 2 * 3_600_000), updatedAt: edge.computedAt,
      events: edgeEvents(edge, nowMs), olderOmitted: false, absentScans: 0, gaps: 0 },
  };
}

/** Drawer data (readDrawer's "c:" shape) for the first statistical signal, and its list item key. */
export function signalDrawerFixture(nowMs) {
  const signal = calRows(nowMs)[0].signal;
  return {
    key: `c:${signal.id}`,
    drawer: { kind: 'statistical', signal, current: true, firstSeenAt: iso(nowMs - 3 * 3_600_000),
      events: [{ seq: 1, kind: 'opened', at: iso(nowMs - 3 * 3_600_000), edge: signal }], olderOmitted: false, absentScans: 0, gaps: 0 },
  };
}

/**
 * Drawer data (readDrawer's shape) for any key the gallery lists ("e:<id>" / "c:<id>"), from the small fixture or the
 * prod-volume one; null for an unknown key (the page then shows "no longer on record", as the app does).
 */
export function galleryDrawer(nowMs, key) {
  const [kind, id] = String(key ?? '').split(':');
  if (kind === 'e') {
    const edge = [...galleryEdges(nowMs), ...volumeEdges(nowMs)].find((e) => e.id === id);
    if (!edge) return null;
    return { kind: 'guaranteed', edge, current: true, firstSeenAt: iso(nowMs - 2 * 3_600_000), updatedAt: edge.computedAt,
      events: edgeEvents(edge, nowMs), olderOmitted: false, absentScans: 0, gaps: 0 };
  }
  if (kind === 'c') {
    const signal = [...calRows(nowMs).map((r) => r.signal), ...volumeSignalRecords(nowMs)].find((x) => x.id === id);
    if (!signal) return null;
    return { kind: 'statistical', signal, current: true, firstSeenAt: iso(nowMs - 3 * 3_600_000),
      events: [{ seq: 1, kind: 'opened', at: iso(nowMs - 3 * 3_600_000), edge: signal }], olderOmitted: false, absentScans: 0, gaps: 0 };
  }
  return null;
}

/**
 * Card sparkline points (readEdgeSpells' shape) for the given edges: a deterministic walk of the logged net per share
 * over the last six hours, ending one step below today's value (the card adds the current row as the last point).
 * @param {number} nowMs @param {any[]} items @returns {Record<string, {at: string, nps: number}[]>}
 */
export function gallerySpark(nowMs, items) {
  /** @type {Record<string, {at: string, nps: number}[]>} */
  const out = {};
  for (const it of items ?? []) {
    const n = 7;
    out[it.id] = Array.from({ length: n }, (_, i) => ({
      at: iso(nowMs - (n - i) * 50 * 60_000),
      nps: Math.round(it.perShare * (0.7 + 0.3 * ((i * 37 + it.id.charCodeAt(0)) % 10) / 10) * 1e6) / 1e6,
    }));
  }
  return out;
}

/** /edge/[id] (EdgeDetail props, minus `canonical`, which the page derives from booksUsed). */
export function edgePageFixture(nowMs) {
  const edge = tradableEdge(nowMs);
  return { edge, current: true, firstSeenAt: iso(nowMs - 131 * 3_600_000), updatedAt: edge.computedAt, events: edgeEvents(edge, nowMs),
    nowMs, olderOmitted: false, absentScans: 0, gaps: 1 };
}

/** /calibration/[marketId] (CalibrationPanel `d`). Both asks sit in the same YES-price band (bins are by the YES price:
 *  the NO ask 0.913 is a YES price of 0.087, the YES ask 0.092), whose live bin says YES resolves 3%: the NO signal is on
 *  the list. `curve` is every stored bin of crypto × 4–14 days (PR 5.6 reliability diagram): live bins carry a rate,
 *  collecting and unconfirmed ones only n (D16). `bands` are the calibration v2 bands (core/calibration/config.json). */
export const CAL_BANDS = [0, 0.01, 0.02, 0.03, 0.05, 0.075, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.925, 0.95, 0.97, 0.98, 0.99, 1];
const CAL_CURVE = [
  { band: 1, status: 'collecting', n: 140, rate: null, lo: null, hi: null, meanPrice: null },
  { band: 2, status: 'live', n: 1210, rate: 0.009, lo: 0.004, hi: 0.017, meanPrice: 0.0248 },
  { band: 3, status: 'live', n: 1490, rate: 0.016, lo: 0.01, hi: 0.025, meanPrice: 0.0391 },
  { band: 4, status: 'unconfirmed', n: 1620, rate: null, lo: null, hi: null, meanPrice: null },
  { band: 5, status: 'live', n: 1840, rate: 0.03, lo: 0.02, hi: 0.04, meanPrice: 0.0868 },
  { band: 6, status: 'live', n: 2304, rate: 0.112, lo: 0.094, hi: 0.132, meanPrice: 0.1462 },
  { band: 7, status: 'collecting', n: 410, rate: null, lo: null, hi: null, meanPrice: null },
];
export function calibrationFixture(nowMs) {
  const s = SIGNALS[0];
  const row = calRows(nowMs)[0].signal;
  const live = CAL_CURVE.find((b) => b.band === 5);
  const bin = { key: 'crypto|5|H2', category: 'crypto', band: 5, horizon: 'H2', status: 'live', n: live.n, rate: live.rate, lo: live.lo, hi: live.hi, meanPrice: live.meanPrice, direction: 'under' };
  return {
    market: { id: row.marketId, question: s.q, endDate: iso(nowMs + s.daysToEnd * DAY), closed: false, volume: 412_000, slug: row.slug },
    eventSlug: s.ev, eventTitle: s.et, category: 'crypto', yesNo: true, daysToEnd: s.daysToEnd, horizon: 'H2',
    sides: [
      { side: 'YES', ask: 0.092, band: 5, bandLabel: '7.5–10%', binKey: 'crypto|5|H2', bin },
      { side: 'NO', ask: s.ask, band: 5, bandLabel: '7.5–10%', binKey: 'crypto|5|H2', bin },
    ],
    booksAt: iso(nowMs - 30_000), booksError: null,
    binsMeta: { version: 'g7', marketCount: 48_210, splitDate: '2025-07-01', builtAt: iso(nowMs - 9 * 3_600_000) },
    curve: CAL_CURVE, bands: CAL_BANDS,
    current: [{ ...row, binsBuiltAt: iso(nowMs - 9 * 3_600_000) }],
    events: [
      { seq: 3, kind: 'resized', reason: null, at: iso(nowMs - 50 * 60_000), books_sha256: 'c5'.repeat(32) },
      { seq: 2, kind: 'opened', reason: null, at: iso(nowMs - 3 * 3_600_000), books_sha256: 'c4'.repeat(32) },
      { seq: 1, kind: 'closed', reason: 'net_not_positive', at: iso(nowMs - 30 * 3_600_000), books_sha256: null },
    ],
    olderOmitted: false,
  };
}

/** /track-record page model: the seeded record world (scores + logs), one page of the filtered rows. */
export function trackRecordFixture(nowMs, filter = {}, p = 1) {
  const { T } = recordWorld(5);
  // PR 6.4: the newest scored edge's logged events carry a "proposed" UMA flag, so its record row shows the chip
  const logs = logsOf(T);
  const page = (lg) => trackRecordPage(buildTrackRecord({ scores: T.signal_scores, logs: lg }), p, filter, { asOf: iso(nowMs - 4 * 60_000), source: 'display' });
  const edgeRow = page(logs).table.rows.find((r) => r.kind === 'edge');
  const flagged = logs.map((l) => (l.kind === 'edge' && l.signalId === edgeRow?.signalId
    ? { ...l, events: l.events.map((e) => ({ ...e, payload: e.payload ? { ...e.payload, resolution: 'proposed' } : e.payload })) } : l));
  return page(flagged);
}

/** Watchlist rail rows (ScanRow), one per kind and lifecycle state. */
export function watchlistFixture(nowMs) {
  const base = { scopes: ['personal'], personal: true, org_id: null, org_ids: [], is_final: false, near_settlement: false, has_scan: true };
  const fetched = iso(nowMs - 2 * 3_600_000);
  const staleAfter = iso(nowMs + 15 * 3_600_000);
  // PR 5.5 quote board fields come from lib/rail-quote.mjs over a hand-written 8-day scalar history per row (the
  // shape market_history has), so the gallery shows what the rail computes; not live data.
  const hist = (kind, key, vals, extra = {}) =>
    vals.map((v, i) => ({ snapshot_date: `2026-12-${String(10 + i).padStart(2, '0')}`, snapshot_hour: 18, source: 'cron', kind, [key]: v, ...extra }));
  const cat = { snapshot: { derived: { kind: 'categorical', dominant_outcome: '2 (50 bps)' } } };
  const lad = { snapshot: { derived: { markets: [{ label: '>$2T' }] } } };
  const bin = { snapshot: { derived: { kind: 'binary' } } };
  const tch = { snapshot: { derived: { kind: 'directional_touch', unit: '' } } };
  const q = (kind, rec, rows) => railQuote(kind, rec, rows);
  return [
    { ...base, market_id: '9001', title: 'Fed rate cuts in 2026', kind: 'categorical', median_display: '41%', reliability_tier: 'high', liquidity_tier: 'high', lifecycle_state: 'OPEN', stale_after: staleAfter, fetched_at: fetched, delta_display: null, delta_dir: 'flat', volume: 18_400_000, volume_24hr: 240_000,
      ...q('categorical', cat, hist('categorical', 'dominant_prob', [0.36, 0.37, 0.39, 0.38, 0.4, 0.4, 0.406, 0.41], { dominant_outcome: '2 (50 bps)' })) },
    { ...base, market_id: '9002', title: 'Amazon market cap at end of 2026', kind: 'threshold_ladder', median_display: '$2.41T', reliability_tier: 'medium', liquidity_tier: 'low', lifecycle_state: 'OPEN', stale_after: staleAfter, fetched_at: fetched, delta_display: null, delta_dir: 'flat', volume: 920_000, volume_24hr: 8_100,
      ...q('threshold_ladder', lad, hist('threshold_ladder', 'implied_median', [2.5, 2.48, 2.47, 2.45, 2.44, 2.44, 2.43, 2.41])) },
    { ...base, market_id: '9003', title: 'Will X happen before 2027?', kind: 'binary', median_display: '<1%', reliability_tier: 'low', liquidity_tier: 'medium', lifecycle_state: 'CLOSED_PENDING', stale_after: iso(nowMs - 3_600_000), fetched_at: iso(nowMs - 20 * 3_600_000), delta_display: null, delta_dir: 'flat', volume: 125_000, volume_24hr: null, near_settlement: true,
      ...q('binary', bin, hist('binary', 'probability', [0.004])) },
    { ...base, market_id: '9004', title: 'WTI hits $60–$100 in January', kind: 'directional_touch', median_display: '$68 – $92', reliability_tier: null, liquidity_tier: null, lifecycle_state: 'RESOLVED', is_final: true, stale_after: null, fetched_at: iso(nowMs - 3 * DAY), delta_display: null, delta_dir: 'flat', volume: 1_234_567, volume_24hr: null,
      ...q('directional_touch', tch, hist('directional_touch', 'touch_range_lo', [70, 69, 68], { touch_range_hi: 92 })) },
  ];
}

/** The market shapes the gallery renders, in route order. */
export const MARKET_SHAPES = Object.freeze(['binary', 'survival', 'bucket', 'bucket-guarded', 'touch', 'categorical', 'deadline-cdf']);

/** The stored record for a shape (market-records.json), or null. @param {string} shape */
export function marketRecord(shape) {
  return MARKET_SHAPES.includes(shape) ? MARKET_RECORDS.records[shape] ?? null : null;
}

/** MarketDetailView props for a shape, with a three-day history so the trend chart has a series. */
export function marketFixture(shape) {
  const record = marketRecord(shape);
  if (!record) return null;
  const d = record.snapshot.derived;
  const rows = ['2026-12-15', '2026-12-16', '2026-12-17'].map((date) => ({
    snapshot_date: date, snapshot_hour: 18, source: 'cron', kind: d.kind ?? 'threshold_ladder',
    implied_median: d.implied_median ?? null, implied_mean: d.implied_mean ?? null, probability: d.probability ?? null,
    confidence_tier: 'medium', record,
  }));
  const hist = buildHistory(rows, record, { backfillStatus: 'done' });
  return {
    record,
    envelope: { market_id: record.asset?.id ?? shape, lifecycle_state: 'OPEN' },
    hist,
    deltas: [],
    movers: { kind: 'ladder', movers: [], period: '30d' },
    narrativeBits: narrativeBitsOf(rows, hist),
    legMovement: null,
    timingEdges: [],
  };
}

/* ── the market pages' opportunities (PR 5.4): items whose legs trade rows of the stored records, so the two-way
 *    G/S links show. Hand-built in the item shape lib/opportunities-format.mjs produces (fields the market view reads);
 *    not live data. ── */
const oppG = (key, trade, valueUsd, legs) => ({ kind: 'guaranteed', key, id: key.slice(2), trade, title: trade, valueUsd, tradable: true, legs });
const oppS = (key, leg, valueUsd) => ({ kind: 'statistical', key, id: key.slice(2), trade: `${leg.side} @ ${leg.ask.toFixed(3)}`, title: leg.question, valueUsd, tradable: true, legs: [leg] });
const MARKET_OPPS = {
  survival: [
    oppG('e:gal-ink-1', 'YES $500M? + NO $1B?', 4.12, [
      { side: 'YES', question: 'Will Ink FDV be above $500M one day after launch?', ask: 0.62 },
      { side: 'NO', question: 'Will Ink FDV be above $1B one day after launch?', ask: 0.36 },
    ]),
    oppS('c:gal-ink-2', { side: 'NO', question: 'Will Ink FDV be above $2B one day after launch?', ask: 0.951 }, 18.4),
  ],
  'deadline-cdf': [
    { ...oppG('e:gal-noble-1', 'YES December 31, 2026? + NO June 30, 2027?', 2.07, [
      { side: 'YES', question: 'Will Noble launch a token by December 31, 2026?', ask: 0.08 },
      { side: 'NO', question: 'Will Noble launch a token by June 30, 2027?', ask: 0.9, resolution: 'proposed' }, // PR 6.4
    ]), resolution: 'proposed' },
    oppS('c:gal-noble-2', { side: 'NO', question: 'Will Noble launch a token by June 30, 2027?', groupItemTitle: 'June 30, 2027', ask: 0.874 }, 9.3),
  ],
  categorical: [oppS('c:gal-fed-1', { side: 'NO', question: 'Will the Fed cut rates 2 times in 2026?', groupItemTitle: '2 (50 bps)', ask: 0.962 }, 12.6)],
  touch: [oppS('c:gal-wti-1', { side: 'NO', question: 'Will WTI hit $100 in January 2027?', ask: 0.941 }, 7.9)],
  binary: [{ ...oppS('c:gal-bin-1', { side: 'NO', question: 'Will X happen before 2027?', ask: 0.994, resolution: 'proposed' }, 3.1), resolution: 'proposed' }],
};

/** The opportunities panel state of a gallery market page (lib/opportunities-view.mjs sidebarState shape). */
export function marketOppsFixture(shape) {
  const items = MARKET_OPPS[shape] ?? [];
  return items.length ? { state: 'list', items } : { state: 'empty' };
}
