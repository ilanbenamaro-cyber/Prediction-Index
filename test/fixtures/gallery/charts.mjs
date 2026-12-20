// test/fixtures/gallery/charts.mjs — fixture props for the chart kit's gallery page (/dev/gallery/charts, PR 5.2) and
// test/chart-kit.test.js. Pure: no DB, no network, no clock (every date is fixed). Where a stored record exists the
// chart is fed from it (market-records.json, the priced gallery edge, the seeded track-record world); the rest are
// small hand-written series in the shape the stored fields have. Nothing here is live market data.
import { marketRecord, edgePageFixture, trackRecordFixture, calibrationFixture } from './index.mjs';
import { unitFromLadder } from '../../../lib/format-detail.mjs';

const DAY = 86_400_000;
const day = (base, i) => new Date(Date.parse(`${base}T00:00:00Z`) + i * DAY).toISOString().slice(0, 10);
const r4 = (x) => Math.round(x * 1e4) / 1e4;

/** A daily series of `n` days ending on `end`, value = f(i). */
function series(end, n, f) {
  const start = day(end, -(n - 1));
  return Array.from({ length: n }, (_, i) => ({ date: day(start, i), value: r4(f(i)) }));
}

const END = '2026-12-17';

/** Single headline line: a Yes/No market's YES chance over 60 days. */
export const binaryHistory = {
  name: 'gal-binary',
  kind: 'binary',
  label: 'YES chance',
  points: series(END, 60, (i) => 0.48 + 0.14 * Math.sin(i / 9) + i * 0.0012),
};

/** Several probability lines on one axis: a categorical market's leaders over 20 days (4 tracked; the chart shows 3). */
export const categoricalHistory = {
  name: 'gal-cat',
  kind: 'categorical',
  label: 'Leading outcomes',
  series: {
    dual: false,
    valueLines: [],
    lowDays: [day(END, -6)],
    probLines: [
      { key: 'o-a', label: '2 cuts', points: series(END, 20, (i) => 0.36 + i * 0.003) },
      { key: 'o-b', label: '1 cut', points: series(END, 20, (i) => 0.31 - i * 0.002) },
      { key: 'o-c', label: '3 cuts', points: series(END, 20, (i) => 0.18 + 0.01 * Math.cos(i / 3)) },
      { key: 'o-d', label: '0 cuts', points: series(END, 20, () => 0.08) },
    ],
  },
};

/** A ladder's series: chance above three levels, plus the implied median and mean with the P25–P75 band. */
export const ladderHistory = {
  name: 'gal-ladder',
  kind: 'threshold_ladder',
  label: 'Implied median',
  unit: 'T',
  series: {
    dual: true,
    lowDays: [day(END, -3), day(END, -2)],
    probLines: [
      { key: 'p-2', threshold: 2, points: series(END, 24, (i) => 0.82 - i * 0.004) },
      { key: 'p-2.5', threshold: 2.5, points: series(END, 24, (i) => 0.52 - i * 0.003) },
      { key: 'p-3', threshold: 3, points: series(END, 24, (i) => 0.21 - i * 0.002) },
    ],
    valueLines: [
      { key: 'median', label: 'Implied median', points: series(END, 24, (i) => 2.55 - i * 0.006) },
      { key: 'mean', label: 'Implied mean', points: series(END, 24, (i) => 2.68 - i * 0.005), faint: true, dashed: true },
    ],
    band: series(END, 24, (i) => 2.1 - i * 0.004).map((p, i) => ({ date: p.date, lo: p.value, hi: r4(3.02 - i * 0.006) })),
  },
};

/** One stored day only: the collecting state. And a market whose backfill is still running. */
export const collectingHistory = { name: 'gal-collect', kind: 'binary', label: 'YES chance', points: series(END, 1, () => 0.4) };
export const backfillingHistory = { name: 'gal-backfill', kind: 'binary', label: 'YES chance', points: [], backfilling: true };

/** Sparklines: net per share over a guaranteed edge's life; a watchlist row's 7 days; too few points. */
export const sparkNet = { name: 'Net per share', format: 'cents', points: series(END, 14, (i) => 0.021 + 0.004 * Math.sin(i / 2) + i * 0.0003) };
export const sparkWatch = { name: '2 cuts', format: 'pct', points: series(END, 7, (i) => 0.39 + i * 0.004) };
export const sparkCollecting = { name: 'Net per share', format: 'cents', points: series(END, 1, () => 0.02) };

/** Ladders from the stored gallery records. */
export function distributionFixture(shape) {
  const d = marketRecord(shape).snapshot.derived;
  return { markets: d.markets, impliedMedian: d.implied_median ?? null, unit: unitFromLadder(d.markets) };
}

/** The stored touch record, and a wider hand-written board whose low bound sits beyond the quoted strikes. */
export function touchFixture() {
  const d = marketRecord('touch').snapshot.derived;
  const r = d.implied_range;
  return { highPts: d.high_series, lowPts: d.low_series, unit: d.unit ?? '', range: { low: r.low, high: r.high, lowLabel: r.low_label, highLabel: r.high_label } };
}
export const touchUnresolved = {
  unit: '',
  highPts: [70, 75, 80, 85, 90, 95, 100, 110].map((level, i) => ({ level, prob: [0.97, 0.88, 0.7, 0.52, 0.34, 0.2, 0.11, 0.04][i] })),
  lowPts: [50, 55, 60].map((level, i) => ({ level, prob: [0.06, 0.12, 0.22][i] })),
  range: { low: null, high: 86, lowLabel: '> $60.00', highLabel: '$86.00' },
};

/** The stored categorical record, and a 14-outcome field (four open from "more"), one leg quoted on one side only. */
export function categoricalFixture() {
  return marketRecord('categorical').snapshot.derived.outcomes;
}
const WIDE = [
  ['NVIDIA', 0.412], ['Microsoft', 0.221], ['Apple', 0.148], ['Alphabet', 0.081], ['Amazon', 0.044], ['Meta', 0.031],
  ['Broadcom', 0.019], ['Tesla', 0.012], ['Berkshire Hathaway', 0.009], ['TSMC', 0.007], ['Saudi Aramco', 0.006],
  ['Eli Lilly', 0.005], ['JPMorgan Chase', 0.004],
];
/** @type {Array<{ label: string, probability: number | null, raw_probability: number, volume: number, bound_only?: 'upper' | 'lower' }>} */
export const categoricalWide = [
  ...WIDE.map(([label, probability], i) => ({ label: String(label), probability: Number(probability), raw_probability: Number(probability), volume: 2_000_000 / (i + 1) })),
  { label: 'Visa', probability: null, raw_probability: 0.001, volume: 12_000, bound_only: 'upper' },
];

/** The stored deadline record (2 dates), and a 5-date board with window bounds and a median window. */
export function timingFixture() {
  const rec = marketRecord('deadline-cdf');
  const d = rec.snapshot.derived;
  return { legs: d.legs, windows: d.windows, hasCurve: true, asOf: rec.snapshot.fetched_at.slice(0, 10), medianIdx: d.windows.length - 1 };
}
export const timingWide = {
  asOf: '2026-12-17',
  hasCurve: true,
  medianIdx: 2,
  legs: [
    ['December 31, 2026', '2026-12-31', 0.06], ['January 31, 2027', '2027-01-31', 0.17], ['March 31, 2027', '2027-03-31', 0.41],
    ['June 30, 2027', '2027-06-30', 0.63], ['December 31, 2027', '2027-12-31', 0.78],
  ].map(([label, deadline, p]) => ({ label, deadline, adjusted_probability: p })),
  windows: [
    { from: null, to: '2026-12-31', probability: 0.06, bounds: { low: 0.04, high: 0.08 } },
    { from: '2026-12-31', to: '2027-01-31', probability: 0.11, bounds: { low: 0.07, high: 0.15 } },
    { from: '2027-01-31', to: '2027-03-31', probability: 0.24, bounds: { low: 0.19, high: 0.3 } },
    { from: '2027-03-31', to: '2027-06-30', probability: 0.22, bounds: { low: 0.16, high: 0.27 } },
    { from: '2027-06-30', to: '2027-12-31', probability: 0.15, bounds: { low: 0.1, high: 0.21 } },
    { from: '2027-12-31', to: null, probability: 0.22, bounds: null },
  ],
};
export const timingUnproven = { ...timingWide, hasCurve: false };

/** Depth ladders: each leg of the priced gallery edge (edge.booksUsed, edge.shares). */
export function depthFixture(nowMs) {
  const { edge } = edgePageFixture(nowMs);
  return edge.legs.map((leg, i) => ({ title: `Leg ${i + 1}: buy ${leg.side}`, levels: edge.booksUsed[i], fill: edge.legShares?.[i] ?? edge.shares }));
}

/** Seven days of open spells (net per share as stored per spell), one still open, one stretch with no scan. */
export const spells = {
  from: '2026-12-10T18:00:00Z',
  to: '2026-12-17T18:00:00Z',
  spells: [
    { openedAt: '2026-12-10T21:10:00Z', closedAt: '2026-12-11T09:40:00Z', netPerShare: 0.0182 },
    { openedAt: '2026-12-12T14:05:00Z', closedAt: '2026-12-13T02:30:00Z', netPerShare: 0.0241 },
    { openedAt: '2026-12-14T08:00:00Z', closedAt: '2026-12-14T19:15:00Z', netPerShare: 0.0117 },
    { openedAt: '2026-12-16T19:31:00Z', closedAt: '2026-12-17T07:36:00Z', netPerShare: 0.0305 },
    { openedAt: '2026-12-17T14:47:00Z', closedAt: null, netPerShare: 0.0276 },
  ],
  gaps: [{ from: '2026-12-15T02:00:00Z', to: '2026-12-15T11:00:00Z' }],
};

/** Calibration bins held by the seeded record world (observed rate and interval at the mean ask paid). */
export function reliabilityFixture(nowMs) {
  const v = trackRecordFixture(nowMs);
  const bins = v.binsHeld.map((b) => ({ label: `${b.binKey} (${b.binsVersion})`, price: b.meanAsk, rate: b.observed.rate, lo: b.observed.lo, hi: b.observed.hi, n: b.observed.n }));
  return { bins };
}

/** The calibration page's live NO-side bin with the ask being judged (NO resolves at 1 − the bin's YES rate). */
export function calibrationReliability(nowMs) {
  const d = calibrationFixture(nowMs);
  const side = d.sides.find((s) => s.bin.status === 'live');
  const b = side.bin;
  return {
    bins: [{ label: `${side.binKey} NO`, price: side.ask, rate: r4(1 - b.rate), lo: r4(1 - b.hi), hi: r4(1 - b.lo), n: b.n }],
    ask: side.ask,
    askLabel: 'Ask now',
  };
}

/** Scored per month, from the seeded record world's scored rows (edge rows → guaranteed, calibration → statistical). */
export function recordFixture(nowMs) {
  const v = trackRecordFixture(nowMs);
  const panel = (key, kind, title, hitLabel, hit) => {
    const by = new Map();
    for (const r of v.scored.rows.filter((x) => x.kind === kind)) {
      const m = r.scoredAt.slice(0, 7);
      const cur = by.get(m) ?? { month: m, scored: 0, hits: 0 };
      cur.scored += 1;
      if (hit(r)) cur.hits += 1;
      by.set(m, cur);
    }
    return { key, title, hitLabel, months: [...by.values()] };
  };
  return {
    panels: [
      panel('guaranteed', 'edge', 'Guaranteed', 'Promise met', (r) => r.promisedMet === true),
      panel('statistical', 'calibration', 'Statistical', 'Won', (r) => r.won === true),
    ],
  };
}

/** A longer record (hand-written monthly counts) so the bars show several months. */
export const recordLong = {
  panels: [
    { key: 'guaranteed', title: 'Guaranteed', hitLabel: 'Promise met', months: [['2026-08', 3, 3], ['2026-09', 5, 5], ['2026-10', 4, 4], ['2026-11', 7, 6], ['2026-12', 6, 6]].map(([month, scored, hits]) => ({ month, scored, hits })) },
    { key: 'statistical', title: 'Statistical', hitLabel: 'Won', months: [['2026-08', 9, 8], ['2026-09', 14, 13], ['2026-10', 11, 9], ['2026-11', 18, 17], ['2026-12', 15, 14]].map(([month, scored, hits]) => ({ month, scored, hits })) },
  ],
};
