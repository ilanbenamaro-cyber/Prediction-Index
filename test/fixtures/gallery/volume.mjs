// test/fixtures/gallery/volume.mjs — a prod-sized Opportunities fixture for the UI gallery (PR 5.3): 20 guaranteed
// edges and 130 statistical signals, the order of the live list in 2026-12 (the audit counted 122 rows on `/`). It
// exists to measure the home page's HTML weight and phone height at realistic volume, so it is generated, not
// hand-written: deterministic (no Math.random), every title a fixture, nothing live.
//   • edges are priced by core's own detector (core/edges/detect.js) on generated order books: some clear the hurdle,
//     some are small, some fees eat (dust), some are below the 4%/yr hurdle because they lock for over a year;
//   • signals follow the same money rule as index.mjs (worst of the two fee models, top-up shares), spread over nine
//     drivers (category × horizon) and 46 events, so exposure groups have the shape the live list has.
import { detectEdges } from '../../../core/edges/detect.js';
import { feeFnFromSchedule } from '../../../lib/ingest/fees.mjs';
import { edgeListRowFromCurrent } from '../../../lib/opportunities-list-read.mjs';

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const FEE = feeFnFromSchedule({ feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } });
const asks = (levels) => ({ asks: levels.map(([p, s]) => ({ price: String(p), size: String(s) })) });
const r6 = (x) => Math.round(x * 1e6) / 1e6;

const ASSETS = ['Bitcoin', 'Ethereum', 'Solana', 'Gold', 'Silver', 'Crude oil', 'Nasdaq 100', 'S&P 500', 'Euro', 'Yen'];
const MONTHS = ['January', 'February', 'March', 'April', 'June', 'September'];

/** 20 threshold boards: [yes ask, no ask, depth, days]. The ask sum sets the gross edge; fees decide the rest. */
const EDGE_SPECS = [
  [0.85, 0.098, 1400, 102], [0.58, 0.36, 2600, 28], [0.71, 0.25, 1800, 45], [0.62, 0.33, 900, 21],
  [0.9, 0.07, 3000, 60], [0.44, 0.5, 1200, 14], [0.77, 0.19, 700, 35], [0.66, 0.31, 600, 9],
  [0.87, 0.098, 900, 380], [0.52, 0.45, 2200, 410], [0.888, 0.098, 200, 70], [0.6, 0.37, 400, 50],
  [0.73, 0.24, 300, 40], [0.81, 0.16, 250, 30], [0.55, 0.42, 150, 18], [0.93, 0.04, 120, 12],
  [0.48, 0.49, 500, 25], [0.69, 0.28, 80, 7], [0.35, 0.62, 60, 5], [0.95, 0.03, 40, 3],
];

function edgeBoards(nowMs) {
  return EDGE_SPECS.map(([y, n, depth, days], i) => {
    const asset = ASSETS[i % ASSETS.length];
    const month = MONTHS[i % MONTHS.length];
    const lo = 100 + i * 10;
    const hi = lo + 5;
    const id = `v${String(i).padStart(2, '0')}`;
    const end = iso(nowMs + days * DAY);
    const leg = (k, level) => ({
      marketId: `${id}${k}`, question: `${asset} above ${level} on ${month} ${10 + (i % 18)}?`, key: level,
      yesToken: `y-${id}${k}`, noToken: `n-${id}${k}`, endDate: end, slug: `${id}-${k}`,
    });
    return {
      structure: {
        family: 'threshold', direction: 'above', eventId: `gv-${id}`, eventSlug: `gallery-volume-${id}`,
        eventTitle: `${asset} above ___ on ${month} ${10 + (i % 18)}? (board ${i + 1})`,
        legs: [leg('a', lo), leg('b', hi)],
      },
      books: new Map([[`y-${id}a`, asks([[y, depth], [r6(y + 0.004), Math.round(depth / 2)]])], [`n-${id}b`, asks([[n, depth], [r6(n + 0.003), Math.round(depth / 2)]])]]),
    };
  });
}

/** The 20 edges, priced by core (validated shape). */
export function volumeEdges(nowMs) {
  const computed = Date.parse(iso(nowMs - 20_000));
  return edgeBoards(nowMs).flatMap(({ structure, books }) => detectEdges(structure, books, { feeFnOf: () => FEE, now: computed }));
}

export function volumeEdgeRows(nowMs) {
  return volumeEdges(nowMs).map((edge, i) =>
    edgeListRowFromCurrent({ id: edge.id, first_seen_at: iso(nowMs - (1 + i) * 1_800_000), edge }));
}

/** Nine drivers (category|band|horizon), weighted like the live list: crypto short-dated dominates. */
/** @type {[string, number][]} */
const DRIVERS = [
  ['crypto|9|H1', 34], ['crypto|9|H2', 22], ['sports|11|H1', 18], ['economy|8|H2', 14], ['politics|10|H3', 12],
  ['crypto|10|H3', 10], ['weather|9|H1', 8], ['finance|9|H2', 7], ['culture|10|H3', 5],
];
const HORIZON_DAYS = { H1: 2, H2: 9, H3: 24 };

/** 130 signals: index → a deterministic ask, bin, size and fee, NO side (the live list is NO-heavy) with some YES. */
function volumeSignals() {
  const out = [];
  let n = 0;
  let ev = 0;
  for (const [binKey, count] of DRIVERS) {
    const [cat, , h] = binKey.split('|');
    const perEvent = cat === 'crypto' ? 4 : 2;
    for (let j = 0; j < count; j++) {
      if (j % perEvent === 0) ev++;
      const k = n++;
      const side = k % 9 === 4 ? 'YES' : 'NO';
      const ask = side === 'NO' ? r6(0.86 + ((k * 37) % 120) / 1000) : r6(0.04 + ((k * 13) % 60) / 1000);
      const edge = 0.006 + ((k * 7) % 25) / 1000; // the side's resolved rate beats the ask by this much
      const rate = side === 'NO' ? 1 - Math.min(0.999, ask + edge) : Math.max(0.001, ask - edge);
      const spread = 0.004 + ((k * 3) % 9) / 1000;
      const lo = Math.max(0.0005, rate - spread);
      const hi = Math.min(0.9995, rate + spread);
      const fee = r6(0.05 * ask * (1 - ask));
      const shares = 150 + ((k * 211) % 2400);
      out.push({
        c: k.toString(16).padStart(16, '0').replace(/^0/, 'f'), q: `Will ${ASSETS[k % ASSETS.length]} ${cat} market ${k + 1} settle ${side === 'NO' ? 'above' : 'below'} its mark?`,
        ev: `gallery-volume-ev-${ev}`, et: `${cat[0].toUpperCase()}${cat.slice(1)} event ${ev}`, side, ask,
        bin: { n: 900 + ((k * 53) % 2000), rate, lo, hi }, binKey, shares, perShareCost: r6(ask + 0.002), fee, daysToEnd: HORIZON_DAYS[h] + (k % 3),
      });
    }
  }
  return out;
}

function signalOf(s, computedAt) {
  const rate = s.side === 'NO' ? 1 - s.bin.rate : s.bin.rate;
  const bound = s.side === 'NO' ? 1 - s.bin.hi : s.bin.lo;
  const evUsdcFee = r6(rate - s.perShareCost - s.fee);
  const evShareFee = r6(rate - s.perShareCost);
  const buyShares = r6(s.shares / (1 - s.fee / s.ask));
  return {
    id: s.c, marketId: `gv-${s.c.slice(-4)}`, question: s.q, eventSlug: s.ev, eventTitle: s.et, slug: `${s.ev}-${s.c.slice(-4)}`,
    side: s.side, ask: s.ask, bin: s.bin, binKey: s.binKey, binsVersion: 'g7', shares: s.shares, perShareCost: s.perShareCost,
    perShareFee: s.fee, evPerShare: Math.min(evUsdcFee, evShareFee), evUsdcFee, evShareFee, edgeAtBound: r6(bound - s.perShareCost - s.fee),
    feeModel: 'worst_of_two_topup', buyShares, booksUsed: [[{ price: s.ask, size: r6(buyShares * 0.6) }, { price: r6(s.ask + 0.002), size: r6(buyShares * 0.4) }]],
    booksSha256: s.c.slice(0, 8).repeat(8), daysToEnd: s.daysToEnd, tradable: true, reason: null, computedAt,
  };
}

/** Full signal records (the drawer reads these) and the calibration_list rows the home reads. */
export function volumeSignalRecords(nowMs) {
  const fresh = iso(nowMs - 25_000);
  return volumeSignals().map((s) => signalOf(s, fresh));
}
export function volumeCalRows(nowMs) {
  return volumeSignalRecords(nowMs).map((signal, i) => ({ first_seen_at: iso(nowMs - (2 + (i % 40)) * 600_000), signal }));
}
