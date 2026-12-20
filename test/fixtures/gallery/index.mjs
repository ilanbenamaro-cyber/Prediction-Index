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
import { edgeListRowFromCurrent } from '../../../lib/opportunities-list-read.mjs';
import { buildOpportunities, parseOppParams } from '../../../lib/opportunities-format.mjs';
import { buildTrackRecord, trackRecordPage } from '../../../lib/record-format.mjs';
import { buildHistory, narrativeBitsOf } from '../../../lib/detail-data.mjs';
import { recordWorld, logsOf } from '../../helpers/record-fixture.mjs';
import MARKET_RECORDS from './market-records.json' with { type: 'json' };

export const FIXTURE_NOTE = 'Fixture data from test/fixtures: not live markets, no database, no sign-in.';

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const FEE = feeFnFromSchedule({ feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } });
const asks = (levels) => ({ asks: levels.map(([p, s]) => ({ price: String(p), size: String(s) })) });

/** Two threshold boards and one deadline board, each with one YES-low + NO-high pair. */
function boards(nowMs) {
  const end = (days) => iso(nowMs + days * DAY);
  const leg = (marketId, question, key, slug, days) => ({ marketId, question, key, yesToken: `y-${marketId}`, noToken: `n-${marketId}`, endDate: end(days), slug });
  return [
    {
      structure: {
        family: 'threshold', direction: 'above', eventId: 'gx-btc-mar', eventSlug: 'gallery-bitcoin-above-on-march-31',
        eventTitle: 'Bitcoin above ___ on March 31?',
        legs: [leg('g101', 'Bitcoin above $110,000 on March 31?', 110000, 'bitcoin-above-110k-mar-31', 102),
          leg('g102', 'Bitcoin above $115,000 on March 31?', 115000, 'bitcoin-above-115k-mar-31', 102)],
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
  ];
}

/** Guaranteed edges priced by core (validated shape; the gold pair is untradable: fees exceed it). */
export function galleryEdges(nowMs) {
  const computed = iso(nowMs - 20_000);
  return boards(nowMs).flatMap(({ structure, books }) =>
    detectEdges(structure, books, { feeFnOf: () => FEE, now: Date.parse(computed) }));
}

const SIGNALS = [
  { c: 'a', q: 'Will the SEC approve a spot SOL ETF by January 31?', ev: 'gallery-sol-etf', et: 'SOL ETF approved by January 31?', side: 'NO', ask: 0.913, bin: { n: 1840, rate: 0.03, lo: 0.02, hi: 0.04 }, binKey: 'crypto|9|H2', evPerShare: 0.0313, shares: 1000, perShareCost: 0.917, daysToEnd: 9 },
  { c: 'b', q: 'Will Arsenal win on December 28?', ev: 'gallery-arsenal-dec-28', et: 'Arsenal vs Brentford', side: 'NO', ask: 0.962, bin: { n: 2210, rate: 0.012, lo: 0.007, hi: 0.019 }, binKey: 'sports|11|H1', evPerShare: 0.0181, shares: 820, perShareCost: 0.966, daysToEnd: 2 },
  { c: 'c', q: 'Will the 10-year yield close above 5% on December 31?', ev: 'gallery-10y-yield', et: '10-year yield above 5% on December 31?', side: 'NO', ask: 0.874, bin: { n: 960, rate: 0.07, lo: 0.051, hi: 0.093 }, binKey: 'economy|8|H2', evPerShare: 0.0402, shares: 460, perShareCost: 0.879, daysToEnd: 12 },
];

function calRows(nowMs) {
  const fresh = iso(nowMs - 25_000);
  const hex16 = (c) => c.repeat(16);
  return SIGNALS.map((s) => ({
    first_seen_at: iso(nowMs - 3 * 3_600_000),
    signal: {
      id: hex16(s.c), marketId: `gal-${s.c}`, question: s.q, eventSlug: s.ev, eventTitle: s.et, slug: `${s.ev}-m`,
      side: s.side, ask: s.ask, bin: s.bin, binKey: s.binKey, binsVersion: 'g7', evPerShare: s.evPerShare,
      shares: s.shares, perShareCost: s.perShareCost, daysToEnd: s.daysToEnd, tradable: true, reason: null, computedAt: fresh,
    },
  }));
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

/** An edge's event log, newest first: opened 2 h ago, resized 40 min ago. */
function edgeEvents(edge, nowMs) {
  return [
    { seq: 2, kind: 'resized', at: iso(nowMs - 40 * 60_000), edge },
    { seq: 1, kind: 'opened', at: iso(nowMs - 2 * 3_600_000), edge },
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

/** /edge/[id] (EdgeDetail props, minus `canonical`, which the page derives from booksUsed). */
export function edgePageFixture(nowMs) {
  const edge = tradableEdge(nowMs);
  return { edge, current: true, firstSeenAt: iso(nowMs - 2 * 3_600_000), updatedAt: edge.computedAt, events: edgeEvents(edge, nowMs),
    nowMs, olderOmitted: false, absentScans: 0, gaps: 0 };
}

/** /calibration/[marketId] (CalibrationPanel `d`): a live NO-side bin, the YES side still collecting. */
export function calibrationFixture(nowMs) {
  const s = SIGNALS[0];
  const row = calRows(nowMs)[0].signal;
  return {
    market: { id: row.marketId, question: s.q, endDate: iso(nowMs + s.daysToEnd * DAY), closed: false, volume: 412_000, slug: row.slug },
    eventSlug: s.ev, eventTitle: s.et, category: 'crypto', yesNo: true, daysToEnd: s.daysToEnd, horizon: 'H2',
    sides: [
      { side: 'YES', ask: 0.092, band: 1, binKey: 'crypto|1|H2', bin: { status: 'collecting', n: 140 } },
      { side: 'NO', ask: s.ask, band: 0, binKey: 'crypto|0|H2', bin: { status: 'live', n: s.bin.n, rate: s.bin.rate, lo: s.bin.lo, hi: s.bin.hi, direction: 'over' } },
    ],
    booksAt: iso(nowMs - 30_000), booksError: null,
    binsMeta: { version: 'g7', marketCount: 48_210, splitDate: '2025-07-01', builtAt: iso(nowMs - 9 * 3_600_000) },
    current: [{ ...row, binsBuiltAt: iso(nowMs - 9 * 3_600_000) }],
    events: [{ seq: 1, kind: 'opened', reason: null, at: iso(nowMs - 3 * 3_600_000), books_sha256: 'c4'.repeat(32) }],
    olderOmitted: false,
  };
}

/** /track-record page model: the seeded record world (scores + logs), page 1 of each table. */
export function trackRecordFixture(nowMs) {
  const { T } = recordWorld(5);
  const v = buildTrackRecord({ scores: T.signal_scores, logs: logsOf(T) });
  return trackRecordPage(v, 1, 1, { asOf: iso(nowMs - 4 * 60_000), source: 'display' });
}

/** Watchlist rail rows (ScanRow), one per kind and lifecycle state. */
export function watchlistFixture(nowMs) {
  const base = { scopes: ['personal'], personal: true, org_id: null, org_ids: [], is_final: false, near_settlement: false, has_scan: true };
  const fetched = iso(nowMs - 2 * 3_600_000);
  const staleAfter = iso(nowMs + 15 * 3_600_000);
  return [
    { ...base, market_id: '9001', title: 'Fed rate cuts in 2026', kind: 'categorical', median_display: '2 cuts 41%', reliability_tier: 'high', liquidity_tier: 'high', lifecycle_state: 'OPEN', stale_after: staleAfter, fetched_at: fetched, delta_display: '+0.4 pp', delta_dir: 'up', volume: 18_400_000, volume_24hr: 240_000 },
    { ...base, market_id: '9002', title: 'Amazon market cap at end of 2026', kind: 'threshold_ladder', median_display: '$2.41T', reliability_tier: 'medium', liquidity_tier: 'low', lifecycle_state: 'OPEN', stale_after: staleAfter, fetched_at: fetched, delta_display: '−1.2%', delta_dir: 'down', volume: 920_000, volume_24hr: 8_100 },
    { ...base, market_id: '9003', title: 'Will X happen before 2027?', kind: 'binary', median_display: '<1%', reliability_tier: 'low', liquidity_tier: 'medium', lifecycle_state: 'CLOSED_PENDING', stale_after: iso(nowMs - 3_600_000), fetched_at: iso(nowMs - 20 * 3_600_000), delta_display: null, delta_dir: 'flat', volume: 125_000, volume_24hr: null, near_settlement: true },
    { ...base, market_id: '9004', title: 'WTI hits ___ in January', kind: 'directional_touch', median_display: '$68 – $92', reliability_tier: null, liquidity_tier: null, lifecycle_state: 'RESOLVED', is_final: true, stale_after: null, fetched_at: iso(nowMs - 3 * DAY), delta_display: null, delta_dir: 'flat', volume: 1_234_567, volume_24hr: null },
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
