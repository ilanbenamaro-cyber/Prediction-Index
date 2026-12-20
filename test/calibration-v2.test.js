// test/calibration-v2.test.js — calibration methodology v2 (PR 4.1, migration 0032; design
// notes/2026-12-quant-v2-design-active.md §4.1). Hermetic: no env, no network.
//   - the JS twin aggregateSamplesV2 equals a careful port of the SQL RPC calibration_aggregates_v2 on fixtures;
//   - the tails are excluded at exactly the SQL literals; a 4.7¢ ask is rated only by the 3–5¢ band;
//   - the clustered Wilson interval against hand-computed numbers; the live gate uses it;
//   - status changes + flips only on the 1st (UTC); baseline; held; the gate's status/flip checks;
//   - refresh wiring (flips before bins, v1 fallback with a loud log), store helpers, migration statics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wilson, wilsonDeff, bandOf } from '../core/calibration/stats.js';
import {
  aggregateSamplesV2,
  buildBinsV2,
  buildBins,
  aggregateSamples,
  statusPlan,
  binFlips,
  planOfStoredBins,
  binsVersionOfV2,
  liveBinsOf,
  inTailsV2,
} from '../core/calibration/bins.js';
import { CONFIG, CONFIG_V1, ownerKnobs, ratingConfigOf, ratingKnobsOf, isV2Knobs } from '../core/calibration/category.js';
import { detectCalibration, nearBinMean, walkSide, inExcludedTail } from '../core/calibration/signal.js';
import { findCandidates } from '../core/calibration/candidates.js';
import { validateSignal } from '../core/calibration/validate.js';
import { checkBinsVersion, checkStatusPlan, checkFlips, checkAggregatesV2, checkSignal, checkMonthlyReview } from '../lib/verify-calibration-checks.mjs';
import { runCalibrationRefresh, rebuildAndWriteBins } from '../lib/calibration-refresh-run.mjs';
import { readAggregatesV2, writeBinFlips, writeBins } from '../lib/calibration-store.mjs';
import { bandLabel } from '../lib/calibration-format.mjs';
import { EXPECTED } from '../lib/verify-grants-checks.mjs';
import { PROBES } from '../lib/migration-ledger.mjs';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);

// ── a faithful port of calibration_aggregates_v2 (0032) — kept independent of aggregateSamplesV2 on purpose ──────
// Each step mirrors one SQL clause: WHERE tails; width_bucket; per_split GROUP BY (+anchor date); merged GROUP BY
// without split; UNION ALL; final GROUP BY with count(*) and the squared sums.
function widthBucket(op, thresholds) {
  // Postgres: number of thresholds <= op (0 below the first)
  let i = 0;
  while (i < thresholds.length && thresholds[i] <= op) i++;
  return i;
}
const roundHalfAwayFromZero = (x) => Math.sign(x) * Math.round(Math.abs(x)); // numeric round(); prices are >= 0
function sqlPort(rows, pBands) {
  const nb = pBands.length;
  const s = rows
    .filter((x) => x.price > 0.002 && x.price < 0.998)
    .map((x) => ({
      cat: x.category,
      hz: x.horizon,
      sp: x.split,
      ad: x.anchor_date,
      yes: x.outcome,
      micros: roundHalfAwayFromZero(x.price * 1000000),
      bd: Math.min(widthBucket(x.price, pBands), nb - 1) - 1,
    }));
  const groupBy = (list, keyOf, init, add) => {
    const m = new Map();
    for (const r of list) {
      const k = keyOf(r);
      if (!m.has(k)) m.set(k, init(r));
      add(m.get(k), r);
    }
    return [...m.values()];
  };
  const perSplit = groupBy(
    s,
    (r) => [r.cat, r.bd, r.hz, r.sp, r.ad].join('\u0000'),
    (r) => ({ cat: r.cat, bd: r.bd, hz: r.hz, sp: r.sp, ad: r.ad, m: 0, kk: 0, spm: 0 }),
    (a, r) => {
      a.m += 1;
      a.kk += r.yes;
      a.spm += r.micros;
    },
  );
  const merged = groupBy(
    perSplit,
    (p) => [p.cat, p.bd, p.hz, p.ad].join('\u0000'),
    (p) => ({ cat: p.cat, bd: p.bd, hz: p.hz, sp: 'all', ad: p.ad, m: 0, kk: 0, spm: 0 }),
    (a, p) => {
      a.m += p.m;
      a.kk += p.kk;
      a.spm += p.spm;
    },
  );
  const u = [...perSplit, ...merged];
  return groupBy(
    u,
    (r) => [r.cat, r.bd, r.hz, r.sp].join('\u0000'),
    (r) => ({ category: r.cat, band: r.bd, horizon: r.hz, split: r.sp, n: 0, k: 0, sum_price_micros: 0, clusters: 0, sum_m2: 0, sum_k2: 0, sum_mk: 0 }),
    (a, r) => {
      a.n += r.m;
      a.k += r.kk;
      a.sum_price_micros += r.spm;
      a.clusters += 1;
      a.sum_m2 += r.m * r.m;
      a.sum_k2 += r.kk * r.kk;
      a.sum_mk += r.m * r.kk;
    },
  );
}
// the store's row mapping (lib/calibration-store.mjs readAggregatesV2), applied to the port's SQL-shaped rows
const fromSql = (r) => ({
  category: r.category,
  band: Number(r.band),
  horizon: r.horizon,
  split: r.split,
  n: Number(r.n),
  k: Number(r.k),
  sumPriceMicros: Number(r.sum_price_micros),
  clusters: Number(r.clusters),
  sumM2: Number(r.sum_m2),
  sumK2: Number(r.sum_k2),
  sumMK: Number(r.sum_mk),
});
const byKey = (rows) => Object.fromEntries(rows.map((r) => [`${r.category}|${r.band}|${r.horizon}|${r.split}`, r]));
// a calibration_samples row (snake) and its sampleFromRow shape (camel)
const row = (category, horizon, split, price, outcome, anchor_date) => ({ category, horizon, split, price, outcome, anchor_date });
const camel = (r) => ({ category: r.category, horizon: r.horizon, split: r.split, price: r.price, outcome: r.outcome, anchorDate: r.anchor_date });

const EDGE_ROWS = [
  // tails: exactly at the literals excluded, just inside kept, 0 and 1 excluded
  row('crypto', 'H2', 'train', 0.002, 0, '2024-05-01'),
  row('crypto', 'H2', 'train', 0.0021, 0, '2024-05-01'),
  row('crypto', 'H2', 'test', 0.998, 1, '2025-08-01'),
  row('crypto', 'H2', 'test', 0.9979, 1, '2025-08-01'),
  row('crypto', 'H2', 'test', 0, 0, '2025-08-01'),
  row('crypto', 'H2', 'test', 1, 1, '2025-08-01'),
  // band edges (lower bound inclusive)
  row('sports', 'H1', 'train', 0.01, 0, '2024-01-02'),
  row('sports', 'H1', 'train', 0.03, 0, '2024-01-02'),
  row('sports', 'H1', 'train', 0.05, 1, '2024-01-03'),
  row('sports', 'H1', 'train', 0.075, 0, '2024-01-03'),
  row('sports', 'H1', 'test', 0.925, 1, '2025-09-09'),
  row('sports', 'H1', 'test', 0.0999999, 0, '2025-09-09'),
  // one anchor date on both sides of the split: two clusters per half, ONE in 'all'
  row('politics', 'H3', 'train', 0.041, 1, '2025-06-20'),
  row('politics', 'H3', 'test', 0.042, 0, '2025-06-20'),
  row('politics', 'H3', 'test', 0.043, 1, '2025-06-21'),
  row('politics', 'H3', 'train', 0.044, 0, '2025-06-19'),
  // half-micro rounding (numeric round is half away from zero; JS Math.round agrees for positive values)
  row('other', 'H2', 'train', 0.4000005, 1, '2024-02-02'),
  row('other', 'H2', 'train', 0.1234565, 0, '2024-02-02'),
];

test('v2 twin: aggregateSamplesV2 == the SQL port on edge rows (tails, band edges, split-spanning dates, rounding)', () => {
  const js = byKey(aggregateSamplesV2(EDGE_ROWS.map(camel)));
  const sql = byKey(sqlPort(EDGE_ROWS, CONFIG.bands).map(fromSql));
  assert.deepEqual(js, sql);
  // the politics band-3 (3–5¢) bin: 2+1+1 dates → 3 train/test clusters, the 06-20 date merges in 'all'
  assert.deepEqual(js['politics|3|H3|train'], {
    category: 'politics',
    band: 3,
    horizon: 'H3',
    split: 'train',
    n: 2,
    k: 1,
    sumPriceMicros: 85000,
    clusters: 2,
    sumM2: 2,
    sumK2: 1,
    sumMK: 1,
  });
  assert.deepEqual(js['politics|3|H3|all'], {
    category: 'politics',
    band: 3,
    horizon: 'H3',
    split: 'all',
    n: 4,
    k: 2,
    sumPriceMicros: 170000,
    clusters: 3,
    sumM2: 6,
    sumK2: 2,
    sumMK: 3,
  });
  // tails: only the two just-inside prices survive in crypto
  assert.equal(js['crypto|0|H2|all'].n, 1);
  assert.equal(js['crypto|19|H2|all'].n, 1);
  assert.equal(
    Object.values(js)
      .filter((a) => a.split === 'all')
      .reduce((t, a) => t + a.n, 0),
    EDGE_ROWS.length - 4,
  );
});

test('v2 twin: equal on a seeded random fixture of 5,000 samples; train + test = all per bin', () => {
  let seed = 20261218;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const cats = ['sports', 'crypto', 'politics', 'finance_econ', 'culture_tech', 'other'];
  const rows = [];
  for (let i = 0; i < 5000; i++) {
    const tail = rnd() < 0.08;
    const price = tail ? (rnd() < 0.5 ? Math.round(rnd() * 2000) / 1e6 : 1 - Math.round(rnd() * 2000) / 1e6) : Math.round(rnd() * 1e6) / 1e6;
    const day = Math.floor(rnd() * 60);
    const date = new Date(Date.parse('2025-06-01') + day * 86_400_000).toISOString().slice(0, 10);
    rows.push(
      row(
        cats[Math.floor(rnd() * cats.length)],
        ['H1', 'H2', 'H3'][Math.floor(rnd() * 3)],
        day < 30 ? 'train' : rnd() < 0.2 ? 'train' : 'test',
        price,
        rnd() < price ? 1 : 0,
        date,
      ),
    );
  }
  const js = aggregateSamplesV2(rows.map(camel));
  assert.deepEqual(byKey(js), byKey(sqlPort(rows, CONFIG.bands).map(fromSql)));
  const b = byKey(js);
  for (const a of js.filter((x) => x.split === 'all')) {
    const t = b[`${a.category}|${a.band}|${a.horizon}|train`],
      s = b[`${a.category}|${a.band}|${a.horizon}|test`];
    assert.equal((t?.n ?? 0) + (s?.n ?? 0), a.n);
    assert.equal((t?.k ?? 0) + (s?.k ?? 0), a.k);
    assert.ok(a.clusters <= (t?.clusters ?? 0) + (s?.clusters ?? 0));
  }
  // and the verify gate's comparison agrees
  assert.deepEqual(checkAggregatesV2(sqlPort(rows, CONFIG.bands).map(fromSql), rows.map(camel)).failures, []);
  const off = sqlPort(rows, CONFIG.bands).map(fromSql);
  off[0] = { ...off[0], sumM2: off[0].sumM2 + 1 };
  assert.match(checkAggregatesV2(off, rows.map(camel)).failures.join(), /sumM2/);
});

test('the SQL carries the same tail literals and band rule as config.json', () => {
  const up = readFileSync(new URL('../supabase/migrations/0032_calibration_v2.sql', import.meta.url), 'utf8');
  assert.match(up, new RegExp(`where x\\.price > ${CONFIG.tailExclusion.atOrBelow} and x\\.price < ${CONFIG.tailExclusion.atOrAbove}`));
  assert.match(up, /least\(width_bucket\(x\.price, p_bands\), nb - 1\) - 1 as bd/);
  assert.equal(inTailsV2(0.002), true);
  assert.equal(inTailsV2(0.0021), false);
  assert.equal(inTailsV2(0.998), true);
  assert.equal(inTailsV2(0.9979), false);
});

// ── clustered interval ──────────────────────────────────────────────────────────────────────────────────────
test('wilsonDeff against a hand-computed fixture (2 anchor dates: 4/5 and 1/5 YES)', () => {
  // p = .5; Σk² = 17, Σmk = 25, Σm² = 50 → Σ(k − p·m)² = 4.5; V_cl = 2/1 · 4.5/100 = .09; V_srs = .25/10 = .025
  // deff = 3.6, n_eff = 2.7778; Wilson(.5, 2.7778) = [.119094, .880906] (hand / calculator)
  const w = wilsonDeff({ n: 10, k: 5, clusters: 2, sumM2: 50, sumK2: 17, sumMK: 25 });
  near(w.deff, 3.6);
  near(w.nEff, 10 / 3.6);
  near(w.lo, 0.11909428, 1e-7);
  near(w.hi, 0.88090572, 1e-7);
  // the iid interval is much narrower: the design effect widens, never narrows
  const iid = wilson(5, 10);
  assert.ok(w.lo < iid.lo && w.hi > iid.hi);
});

test('wilsonDeff edge cases: deff floored at 1 (= iid Wilson), p = 0 / 1 snap, one cluster -> n_eff = 1, bad input throws', () => {
  // three dates of 2/4: no between-date spread → V_cl = 0 → deff 1 → exactly wilson(6, 12) = [.253778, .746222]
  const flat = wilsonDeff({ n: 12, k: 6, clusters: 3, sumM2: 48, sumK2: 12, sumMK: 24 });
  assert.equal(flat.deff, 1);
  assert.deepEqual([flat.lo, flat.hi], [wilson(6, 12).lo, wilson(6, 12).hi]);
  near(flat.lo, 0.25377817, 1e-7);
  const zero = wilsonDeff({ n: 50, k: 0, clusters: 5, sumM2: 500, sumK2: 0, sumMK: 0 });
  assert.equal(zero.lo, 0);
  assert.equal(zero.deff, 1);
  near(zero.hi, wilson(0, 50).hi);
  const all = wilsonDeff({ n: 50, k: 50, clusters: 5, sumM2: 500, sumK2: 500, sumMK: 500 });
  assert.equal(all.hi, 1);
  const one = wilsonDeff({ n: 40, k: 10, clusters: 1, sumM2: 1600, sumK2: 100, sumMK: 400 });
  assert.equal(one.nEff, 1);
  assert.throws(() => wilsonDeff({ n: 0, k: 0, clusters: 0, sumM2: 0, sumK2: 0, sumMK: 0 }), /n must be/);
  assert.throws(() => wilsonDeff({ n: 10, k: 5, clusters: 2, sumM2: NaN, sumK2: 1, sumMK: 1 }), /sumM2/);
});

// one bin's train + test from per-date (m, k) lists, priced at `price`
function binSamples({ category = 'sports', price, horizon = 'H2', train, test }) {
  const out = [];
  const add = (split, dates, base) =>
    dates.forEach(([m, k], i) => {
      const d = new Date(Date.parse(base) + i * 86_400_000).toISOString().slice(0, 10);
      for (let j = 0; j < m; j++) out.push({ category, horizon, split, price, outcome: j < k ? 1 : 0, anchorDate: d });
    });
  add('train', train, '2024-03-01');
  add('test', test, '2025-09-01');
  return out;
}

test('the live gate uses the clustered halves: iid says live, clustering says unconfirmed', () => {
  // each half: 4 dates × 50 at 52¢ (band 10, 50–60¢), YES 50, 50, 10, 10 → p = .6; iid Wilson [.531, .665] excludes
  // the mean .52 ("over"), but Σ(k − .6·50)² = 1600 → deff 44.4, n_eff 4.5 → [.218, .890] includes it
  const samples = binSamples({
    price: 0.52,
    train: [
      [50, 50],
      [50, 50],
      [50, 10],
      [50, 10],
    ],
    test: [
      [50, 50],
      [50, 50],
      [50, 10],
      [50, 10],
    ],
  });
  const v2 = buildBinsV2(aggregateSamplesV2(samples)).bins.find((b) => b.key === 'sports|10|H2');
  assert.equal(v2.status, 'unconfirmed');
  near(v2.train.deff, 44.44444444, 1e-6);
  near(v2.train.lo, 0.21831371, 1e-7);
  near(v2.train.hi, 0.88957926, 1e-7);
  // the same samples under v1 (iid): live — the difference is exactly the design effect
  const v1samples = samples.map((s) => ({ ...s, band: bandOf(s.price, CONFIG_V1) }));
  assert.equal(buildBins(aggregateSamples(v1samples)).bins.find((b) => b.key === 'sports|6|H2').status, 'live'); // v1 band 6 = 50–60¢
  // spread evenly over 40 dates instead (5 per date, 3 YES each): deff ≈ 1 → live, served interval = iid at n 400
  const even = binSamples({ price: 0.52, train: Array(40).fill([5, 3]), test: Array(40).fill([5, 3]) });
  const e = buildBinsV2(aggregateSamplesV2(even)).bins.find((b) => b.key === 'sports|10|H2');
  assert.equal(e.status, 'live');
  assert.equal(e.direction, 'over');
  assert.equal(e.deff, 1);
  assert.deepEqual([e.lo, e.hi], [wilson(240, 400).lo, wilson(240, 400).hi]);
  near(e.meanPrice, 0.52);
  assert.equal(e.bandLo, 0.5);
  assert.equal(e.bandHi, 0.6);
  assert.deepEqual(Object.keys(liveBinsOf(buildBinsV2(aggregateSamplesV2(even)).bins)), ['sports|10|H2']);
});

test('buildBinsV2: 360 bins, v2 knobs hashed (methodologyVersion, bands, tails, gap fraction), order-independent', () => {
  const aggs = aggregateSamplesV2(EDGE_ROWS.map(camel));
  const a = buildBinsV2(aggs);
  assert.equal(a.bins.length, 360);
  assert.equal(buildBinsV2([...aggs].reverse()).version, a.version);
  for (const [k, v] of [
    ['methodologyVersion', '2.0.1'],
    ['maxGapBandFraction', 0.4],
    ['tailExclusion', { atOrBelow: 0.001, atOrAbove: 0.999 }],
  ]) {
    assert.notEqual(buildBinsV2(aggs, { ...CONFIG, [k]: v }).version, a.version, k);
  }
  assert.equal(binsVersionOfV2(aggs, ownerKnobs(CONFIG), { mode: 'baseline', held: null }), a.version);
  assert.equal(ownerKnobs(CONFIG).methodologyVersion, '2.0.0');
  // v1 knobs hash exactly as before v2 (no new keys leak into the v1 record)
  assert.deepEqual(Object.keys(ownerKnobs(CONFIG_V1)), [
    'startDate',
    'splitDate',
    'minN',
    'historyMinVolume',
    'z',
    'horizons',
    'bands',
    'categories',
    'maxGapFromBinMean',
  ]);
});

// ── 4.7¢: only the 3–5¢ band rates it ───────────────────────────────────────────────────────────────────────
const NOW = Date.parse('2026-12-15T12:00:00Z');
const END = new Date(NOW + 7 * 86_400_000).toISOString(); // H2
const cand = {
  marketId: 'eth900',
  eventId: 'e',
  question: 'Will Ethereum dip to $900 in December?',
  endDate: END,
  category: 'crypto',
  volume: 50_000,
  outcomes: '["Yes", "No"]',
  yesToken: 'y',
  noToken: 'n',
  fee: 0,
};
const noBook = (levels) => new Map([['n', { asks: levels.map(([p, s]) => ({ price: String(p), size: String(s) })).reverse() }]]);
const info = { feesEnabled: false };
const zeroFee = () => 0;
// a sub-cent band-0 bin (the v1 failure mode) AND a 3–5¢ band-3 bin, both 'under' (NO side)
const B0 = { n: 900, k: 1, rate: 0.0011, lo: 0.0002, hi: 0.006, meanPrice: 0.005, direction: 'under' };
const B3 = { n: 400, k: 4, rate: 0.01, lo: 0.004, hi: 0.025, meanPrice: 0.038, direction: 'under' };
const detectV2 = (liveBins, levels) =>
  detectCalibration(cand, noBook(levels), { liveBins, binsVersion: 'v2', now: NOW, feeFnOf: () => zeroFee, feeInfoOf: () => info }, CONFIG);

test('a 4.7¢ (implied YES) ask is rated only by the 3–5¢ band', () => {
  assert.equal(bandOf(0.047), 3);
  assert.equal(bandLabel(3, CONFIG.bands), '3–5%');
  const [s, ...rest] = detectV2({ 'crypto|0|H2': B0, 'crypto|3|H2': B3 }, [[0.953, 1000]]);
  assert.equal(rest.length, 0);
  assert.equal(s.binKey, 'crypto|3|H2');
  assert.equal(s.band, 3);
  assert.equal(s.bin.meanPrice, 0.038);
  assert.equal(s.side, 'NO');
  near(s.edgeAtBound, 1 - B3.hi - 0.953, 1e-6);
  assert.deepEqual(validateSignal(s), { ok: true });
  // band 3 not live → NO signal; the sub-cent band-0 bin is never borrowed
  assert.deepEqual(detectV2({ 'crypto|0|H2': B0 }, [[0.953, 1000]]), []);
  // under v1 rating the same ask lands in v1 band 0 (0–5¢); the 1¢ guard is all that stops it
  assert.equal(bandOf(0.047, ratingConfigOf(null)), 0);
});

test('v2 price-gap guard = ½ band width: 3–5¢ band (half = 1¢) around its mean', () => {
  // mean 3.8¢: 4.7¢ is .9¢ away → rated; mean 3.4¢: 1.3¢ away → not rated (the bound alone would pass)
  assert.equal(nearBinMean(0.047, B3, CONFIG, 3), true);
  assert.equal(nearBinMean(0.047, { ...B3, meanPrice: 0.034 }, CONFIG, 3), false);
  assert.ok(1 - B3.hi - 0.953 > 0);
  assert.deepEqual(detectV2({ 'crypto|3|H2': { ...B3, meanPrice: 0.034 } }, [[0.953, 1000]]), []);
  // inclusive at exactly half the width (float-tolerant); band 5 (7.5–10¢) half = 1.25¢
  assert.equal(nearBinMean(0.048, B3, CONFIG, 3), true);
  assert.equal(nearBinMean(0.0874, { meanPrice: 0.075 }, CONFIG, 5), true);
  assert.equal(nearBinMean(0.0876, { meanPrice: 0.075 }, CONFIG, 5), false);
  // the walk stops at the first level past the gap (implied 4.85¢ is 1.05¢ from 3.8¢)
  const w = walkSide({
    ladder: [
      { price: 0.953, size: 10 },
      { price: 0.9515, size: 10 },
    ],
    side: 'NO',
    band: 3,
    bin: B3,
    feeFn: zeroFee,
    cfg: CONFIG,
  });
  assert.deepEqual(
    w.levels.map((l) => l.price),
    [0.953],
  );
  // a v2 config without a valid band throws (the guard never silently vanishes)
  assert.throws(() => nearBinMean(0.047, B3, CONFIG), /band/);
  assert.throws(() => nearBinMean(0.047, B3, { ...CONFIG, maxGapBandFraction: -1 }, 3), /maxGapBandFraction/);
});

test('rating follows the bins: v1 knobs → 12 bands + 1¢; v2 knobs → 20 bands + ½ band; the prefilter and gate agree', () => {
  const v1 = ratingConfigOf(null),
    v2 = ratingConfigOf(ownerKnobs(CONFIG));
  assert.equal(v1.bands.length, 13);
  assert.equal(v1.maxGapFromBinMean, 0.01);
  assert.equal(v1.maxGapBandFraction, undefined);
  assert.equal(v2.bands.length, 21);
  assert.equal(v2.maxGapBandFraction, 0.5);
  assert.equal(v2.maxGapFromBinMean, undefined);
  assert.deepEqual(ratingKnobsOf(ownerKnobs(CONFIG)), {
    methodologyVersion: '2.0.0',
    bands: CONFIG.bands,
    maxGapBandFraction: 0.5,
    tailExclusion: CONFIG.tailExclusion,
  });
  assert.deepEqual(ratingConfigOf(ratingKnobsOf(ownerKnobs(CONFIG))).bands, CONFIG.bands);
  assert.equal(isV2Knobs(ownerKnobs(CONFIG)), true);
  assert.equal(isV2Knobs(ownerKnobs(CONFIG_V1)), false);
  assert.equal(isV2Knobs(null), false);
  // prefilter: YES bid 4.7¢ is the NO side's implied YES → band 3 under v2
  const mkt = { id: 'm', question: 'Q', endDate: END, outcomes: '["Yes", "No"]', volumeNum: 50_000, clobTokenIds: ['y', 'n'], bestAsk: 0.06, bestBid: 0.047 };
  const opts = { now: NOW, feeFnOfMarket: () => zeroFee, feeIndexOf: () => 0 };
  assert.equal(findCandidates([{ id: 'e', tags: ['Crypto'], markets: [mkt] }], { 'crypto|3|H2': B3 }, opts, v2).candidates.length, 1);
  assert.equal(findCandidates([{ id: 'e', tags: ['Crypto'], markets: [mkt] }], { 'crypto|0|H2': B0 }, opts, v2).candidates.length, 0);
  // gate: the signal replays under its bins' v2 config; the same signal checked against v1 bins fails loudly
  const [s] = detectV2({ 'crypto|3|H2': B3 }, [[0.953, 1000]]);
  const binsV2 = { config: ownerKnobs(CONFIG), bins: new Map([['crypto|3|H2', { key: 'crypto|3|H2', status: 'live', ...B3 }]]) };
  assert.deepEqual(checkSignal(s, { binsOfVersion: binsV2, rowId: s.id }).failures, []);
  const asV1 = checkSignal(s, { binsOfVersion: { ...binsV2, config: ownerKnobs(CONFIG_V1) }, rowId: s.id }).failures;
  // (v1 band 3 is 20–30¢: an implied 4.7¢ level is outside it, so the replay under v1 bands finds no edge)
  assert.ok(
    asV1.some((f) => /replay: no edge/.test(f)),
    asV1.join('\n'),
  );
});

// ── monthly status review, flips, baseline ──────────────────────────────────────────────────────────────────
const LIVE_EVEN = binSamples({ price: 0.52, train: Array(40).fill([5, 3]), test: Array(40).fill([5, 3]) }); // sports|10|H2 live
const NOT_YET = binSamples({ price: 0.52, train: Array(40).fill([5, 3]), test: Array(30).fill([5, 3]) }); // test n 150 → collecting
const KEY = 'sports|10|H2';
const D1 = Date.parse('2027-01-01T03:30:00Z'),
  D2 = Date.parse('2027-01-02T03:30:00Z'),
  D15 = Date.parse('2026-12-15T03:30:00Z');
const stored = (built, builtAt, config = ownerKnobs(CONFIG)) => ({ version: built.version, builtAt, config, bins: new Map(built.bins.map((b) => [b.key, b])) });

test('statusPlan: baseline without a v2 prior (none, or a v1 row); review on the 1st (UTC); held otherwise', () => {
  const prior = stored(buildBinsV2(aggregateSamplesV2(NOT_YET)), '2026-12-14T03:30:00Z');
  assert.equal(statusPlan(null, D15).mode, 'baseline');
  assert.equal(statusPlan({ ...prior, config: ownerKnobs(CONFIG_V1) }, D15).mode, 'baseline');
  assert.equal(statusPlan(prior, D1).mode, 'review');
  assert.equal(statusPlan(prior, Date.parse('2027-01-01T23:59:59Z')).mode, 'review');
  assert.equal(statusPlan(prior, Date.parse('2026-12-31T23:59:59Z')).mode, 'held');
  const held = statusPlan(prior, D2);
  assert.equal(held.mode, 'held');
  assert.equal(held.held.get(KEY).status, 'collecting');
  assert.throws(() => statusPlan(prior, NaN), /nowMs/);
});

test('flips are logged only by the build on the 1st: held days carry the status and log nothing', () => {
  const prior = stored(buildBinsV2(aggregateSamplesV2(NOT_YET)), '2026-12-31T03:30:00Z');
  assert.equal(prior.bins.get(KEY).status, 'collecting');
  const aggs = aggregateSamplesV2(LIVE_EVEN); // the data now supports live
  // Jan 2 (held): still collecting, no rate, no flips — though the data would make it live
  const heldPlan = statusPlan(prior, D2);
  const held = buildBinsV2(aggs, CONFIG, heldPlan);
  const hb = held.bins.find((b) => b.key === KEY);
  assert.equal(hb.status, 'collecting');
  assert.equal(hb.reviewStatus, 'live');
  assert.equal(hb.statusBasis, 'held');
  assert.equal(hb.rate, null);
  assert.deepEqual(binFlips(prior, held.bins, 'held'), []);
  assert.deepEqual(Object.keys(liveBinsOf(held.bins)), []);
  // Jan 1 (review): live, one flip with its reason
  const review = buildBinsV2(aggs, CONFIG, statusPlan(prior, D1));
  assert.equal(review.bins.find((b) => b.key === KEY).status, 'live');
  assert.deepEqual(binFlips(prior, review.bins, 'review'), [{ binKey: KEY, oldStatus: 'collecting', newStatus: 'live', reason: 'bias_confirmed' }]);
  // and back: a live prior whose data no longer passes → held keeps it live (with its numbers); review demotes it
  const livePrior = stored(review, '2027-01-01T03:30:00Z');
  const keep = buildBinsV2(aggregateSamplesV2(NOT_YET), CONFIG, statusPlan(livePrior, D2));
  const kb = keep.bins.find((b) => b.key === KEY);
  assert.equal(kb.status, 'live');
  assert.equal(kb.direction, 'over');
  assert.ok(kb.rate > 0);
  const demote = buildBinsV2(aggregateSamplesV2(NOT_YET), CONFIG, statusPlan(livePrior, Date.parse('2027-02-01T03:30:00Z')));
  assert.deepEqual(binFlips(livePrior, demote.bins, 'review'), [{ binKey: KEY, oldStatus: 'live', newStatus: 'collecting', reason: 'n_below_min' }]);
  // a status change that does not cross the live line is not a flip
  const unconf = new Map(prior.bins);
  unconf.set(KEY, { ...prior.bins.get(KEY), status: 'unconfirmed' });
  assert.deepEqual(binFlips({ ...prior, bins: unconf }, buildBinsV2(aggregateSamplesV2(NOT_YET), CONFIG, { mode: 'review', held: null }).bins, 'review'), []);
  // held statuses are hashed: same data, different carried status → different version
  assert.notEqual(held.version, review.version);
  assert.equal(buildBinsV2(aggs, CONFIG, statusPlan(prior, D2)).version, held.version);
});

test('baseline: the first v2 build logs one row per live bin (old status null)', () => {
  const base = buildBinsV2(aggregateSamplesV2(LIVE_EVEN), CONFIG, statusPlan(null, D15));
  assert.deepEqual(binFlips(null, base.bins, 'baseline'), [{ binKey: KEY, oldStatus: null, newStatus: 'live', reason: 'baseline' }]);
  assert.ok(base.bins.every((b) => b.statusBasis === 'baseline'));
});

test('gate: rebuild under the stored plan; status rule and flip rows checked against the previous build', () => {
  const prior = stored(buildBinsV2(aggregateSamplesV2(NOT_YET)), '2026-12-31T03:30:00Z');
  const aggs = aggregateSamplesV2(LIVE_EVEN);
  const review = buildBinsV2(aggs, CONFIG, statusPlan(prior, D1));
  const latest = stored(review, '2027-01-01T03:30:00.000Z');
  assert.deepEqual(checkBinsVersion({ latest, aggs: [], aggsV2: aggs }).failures, []);
  assert.match(checkBinsVersion({ latest, aggs: [], aggsV2: null }).failures.join(), /v2 RPC aggregates are unavailable/);
  assert.deepEqual(checkStatusPlan(latest, prior).failures, []);
  const flipRows = [{ id: 1, bin_key: KEY, old_status: 'collecting', new_status: 'live', reason: 'bias_confirmed', bins_version: latest.version }];
  assert.deepEqual(checkFlips(latest, prior, flipRows).failures, []);
  assert.match(checkFlips(latest, prior, []).failures.join(), /missing flip sports\|10\|H2:collecting->live/);
  assert.match(checkFlips(latest, prior, [...flipRows, { ...flipRows[0], id: 2, bin_key: 'x|0|H1' }]).failures.join(), /unexpected flip/);
  // a "review" stamped on the 2nd, or a held build on the 1st, fails the status rule
  assert.match(checkStatusPlan({ ...latest, builtAt: '2027-01-02T03:30:00Z' }, prior).failures.join(), /not the 1st/);
  const held = stored(buildBinsV2(aggs, CONFIG, statusPlan(prior, D2)), '2027-01-01T05:00:00Z');
  assert.match(checkStatusPlan(held, prior).failures.join(), /monthly review was skipped/);
  // held statuses must equal the previous build's
  const heldOk = stored(buildBinsV2(aggs, CONFIG, statusPlan(prior, D2)), '2027-01-02T03:30:00Z');
  assert.deepEqual(checkStatusPlan(heldOk, prior).failures, []);
  assert.deepEqual(checkBinsVersion({ latest: heldOk, aggs: [], aggsV2: aggs }).failures, []);
  const tampered = new Map(heldOk.bins);
  tampered.set(KEY, { ...heldOk.bins.get(KEY), status: 'live' });
  assert.match(checkStatusPlan({ ...heldOk, bins: tampered }, prior).failures.join(), /held bin sports\|10\|H2 is live/);
  assert.equal(checkFlips(heldOk, prior, []).failures.length, 0);
  // baseline while a same-methodology prior exists fails
  const base = stored(buildBinsV2(aggs, CONFIG, { mode: 'baseline', held: null }), '2027-01-03T03:30:00Z');
  assert.match(checkStatusPlan(base, prior).failures.join(), /baseline build/);
  assert.deepEqual(checkStatusPlan(base, { ...prior, config: ownerKnobs(CONFIG_V1) }).failures, []);
  assert.equal(planOfStoredBins({ bins: [{ statusBasis: 'held' }, { statusBasis: 'review' }] }).mode, null);
  // a v1 latest is not subject to any of this
  assert.deepEqual(checkStatusPlan({ ...latest, config: ownerKnobs(CONFIG_V1) }, prior).failures, []);
});

// ── refresh wiring ──────────────────────────────────────────────────────────────────────────────────────────
function fakeStore({ v2 = aggregateSamplesV2(LIVE_EVEN), prior = null } = {}) {
  const calls = [];
  return {
    calls,
    store: {
      readAggregates: async () => {
        calls.push(['readAggregates']);
        return aggregateSamples(LIVE_EVEN.map((s) => ({ ...s, band: bandOf(s.price, CONFIG_V1) })));
      },
      readAggregatesV2: async (bands) => {
        calls.push(['readAggregatesV2', bands.length]);
        return v2;
      },
      readLatestBins: async () => prior,
      readCounts: async () => ({ samples: 480, marketsWithSamples: 480, source: 'rpc' }),
      writeBinFlips: async (f, meta) => {
        calls.push(['writeBinFlips', f, meta]);
        return { written: f.length };
      },
      writeBins: async (b) => {
        calls.push(['writeBins', b]);
      },
    },
  };
}

test('rebuildAndWriteBins: baseline flips are written BEFORE the bins row, with the same version and built_at', async () => {
  const { store, calls } = fakeStore();
  const logs = [];
  const r = await rebuildAndWriteBins(store, (...a) => logs.push(a.join(' ')), { nowMs: D15, watermark: 'w' });
  assert.equal(r.binsMethod, 'v2');
  assert.equal(r.statusMode, 'baseline');
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['readAggregatesV2', 'writeBinFlips', 'writeBins'],
  );
  const [, flips, meta] = calls[1];
  assert.deepEqual(flips, [{ binKey: KEY, oldStatus: null, newStatus: 'live', reason: 'baseline' }]);
  const bins = calls[2][1];
  assert.deepEqual(meta, { binsVersion: bins.version, builtAt: '2026-12-15T03:30:00.000Z' });
  assert.equal(bins.builtAt, '2026-12-15T03:30:00.000Z');
  assert.equal(bins.config.methodologyVersion, '2.0.0');
  assert.equal(bins.bins.length, 360);
});

test('rebuildAndWriteBins: a held day writes no flips; the 1st writes the review flips', async () => {
  const prior = stored(buildBinsV2(aggregateSamplesV2(NOT_YET)), '2026-12-31T03:30:00Z');
  let f = fakeStore({ prior });
  await rebuildAndWriteBins(f.store, () => {}, { nowMs: D2, watermark: null });
  assert.deepEqual(
    f.calls.map((c) => c[0]),
    ['readAggregatesV2', 'writeBins'],
  );
  assert.equal(f.calls[1][1].bins.find((b) => b.key === KEY).status, 'collecting');
  f = fakeStore({ prior });
  await rebuildAndWriteBins(f.store, () => {}, { nowMs: D1, watermark: null });
  assert.deepEqual(
    f.calls.map((c) => c[0]),
    ['readAggregatesV2', 'writeBinFlips', 'writeBins'],
  );
  assert.deepEqual(f.calls[1][1], [{ binKey: KEY, oldStatus: 'collecting', newStatus: 'live', reason: 'bias_confirmed' }]);
});

test('deploy order: v2 RPC missing (null) or no v2 store → LOUD log and the v1 build with frozen v1 knobs', async () => {
  for (const variant of ['null', 'absent']) {
    const { store, calls } = fakeStore({ v2: null });
    if (variant === 'absent') delete store.readAggregatesV2;
    const logs = [];
    const r = await rebuildAndWriteBins(store, (...a) => logs.push(a.join(' ')), { nowMs: D15, watermark: 'w' });
    assert.equal(r.binsMethod, 'v1_fallback');
    assert.ok(
      logs.some((l) => /CALIBRATION V2 RPC MISSING/.test(l)),
      variant,
    );
    const bins = calls.find((c) => c[0] === 'writeBins')[1];
    assert.deepEqual(bins.config, ownerKnobs(CONFIG_V1));
    assert.equal(bins.bins.length, 216);
    assert.equal(
      calls.some((c) => c[0] === 'writeBinFlips'),
      false,
    );
    // and it is the exact v1 version the old code would have built
    assert.equal(bins.version, buildBins(await store.readAggregates(), CONFIG_V1).version);
  }
});

test('a v2 build with flips but no writeBinFlips store fails loud (no silent loss of the flip log)', async () => {
  const { store } = fakeStore();
  delete store.writeBinFlips;
  await assert.rejects(
    rebuildAndWriteBins(store, () => {}, { nowMs: D15, watermark: null }),
    /writeBinFlips/,
  );
});

test('runCalibrationRefresh reports binsMethod / statusMode / flips from the rebuild', async () => {
  const { store } = fakeStore();
  const deps = {
    ingest: { walkResolvedMarkets: async () => ({}), getPriceHistory: async () => [] },
    store: { ...store, filterUnprocessed: async (ids) => ids, upsertSamples: async () => {}, recordMarkets: async () => {} },
    log: () => {},
  };
  const r = await runCalibrationRefresh(deps, { walks: [{ source: 'closedEvents' }], budgetMs: 60_000, clock: () => D15 });
  assert.equal(r.binsMethod, 'v2');
  assert.equal(r.statusMode, 'baseline');
  assert.equal(r.flips, 1);
  assert.equal(r.live, 1);
});

// ── store helpers ───────────────────────────────────────────────────────────────────────────────────────────
// a chainable fake of client.rpc(...).order(...).range(from, to), serving `rows` (or an error) in pages
function rpcClient(rowsOrError, seen = []) {
  return {
    rpc(fn, args) {
      const q = {
        order: (col) => {
          seen.push(['order', col]);
          return q;
        },
        range: async (from, to) => {
          seen.push([fn, args, from, to]);
          return Array.isArray(rowsOrError) ? { data: rowsOrError.slice(from, to + 1), error: null } : { data: null, error: rowsOrError };
        },
      };
      return q;
    },
  };
}

test('readAggregatesV2: pages past the 1,000-row cap in a stable order, coerces bigint strings; missing RPC → null + loud log; other errors throw', async () => {
  const one = {
    category: 'sports',
    band: '10',
    horizon: 'H2',
    split: 'all',
    n: '400',
    k: '240',
    sum_price_micros: '208000000',
    clusters: '80',
    sum_m2: '2000',
    sum_k2: '720',
    sum_mk: '1200',
  };
  const seen = [];
  assert.deepEqual(await readAggregatesV2(CONFIG.bands, rpcClient([one], seen)), [
    {
      category: 'sports',
      band: 10,
      horizon: 'H2',
      split: 'all',
      n: 400,
      k: 240,
      sumPriceMicros: 208000000,
      clusters: 80,
      sumM2: 2000,
      sumK2: 720,
      sumMK: 1200,
    },
  ]);
  assert.deepEqual(
    seen.find((x) => x[0] === 'calibration_aggregates_v2'),
    ['calibration_aggregates_v2', { p_bands: CONFIG.bands }, 0, 999],
  );
  assert.deepEqual(
    seen.filter((x) => x[0] === 'order').map((x) => x[1]),
    ['category', 'band', 'horizon', 'split'],
  );
  // 1,080 rows (360 bins × 3 splits): two pages, nothing lost
  const many = [];
  for (let b = 0; b < 360; b++) for (const split of ['train', 'test', 'all']) many.push({ ...one, band: String(b), split });
  const got = await readAggregatesV2(CONFIG.bands, rpcClient(many));
  assert.equal(got.length, 1080);
  // overlapping pages (an unstable order) are caught
  const dup = rpcClient(many);
  const realRpc = dup.rpc;
  dup.rpc = (fn, args) => {
    const q = realRpc(fn, args);
    const r = q.range;
    q.range = (from, to) => r(Math.max(0, from - 5), to);
    return q;
  };
  await assert.rejects(readAggregatesV2(CONFIG.bands, dup), /duplicate/);
  for (const code of ['PGRST202', '42883']) {
    const logs = [];
    assert.equal(await readAggregatesV2(CONFIG.bands, rpcClient({ code, message: 'nope' }), (m) => logs.push(m)), null);
    assert.match(logs[0], /CALIBRATION V2 RPC MISSING/);
  }
  await assert.rejects(readAggregatesV2(CONFIG.bands, rpcClient({ code: '57014', message: 'statement timeout' })), /statement timeout/);
});

function flipsDb({ dropKeys = [] } = {}) {
  const rows = [];
  const upserts = [];
  return {
    rows,
    upserts,
    from: () => ({
      upsert: async (part, opts) => {
        upserts.push(opts);
        for (const r of part)
          if (!dropKeys.includes(r.bin_key) && !rows.some((x) => x.bins_version === r.bins_version && x.bin_key === r.bin_key))
            rows.push({ id: rows.length + 1, ...r });
        return { error: null };
      },
      select: () => {
        const q = {
          _v: null,
          eq(_c, v) {
            q._v = v;
            return q;
          },
          order() {
            return Promise.resolve({ data: rows.filter((r) => r.bins_version === q._v), error: null });
          },
        };
        return q;
      },
    }),
  };
}

test('writeBinFlips: ignore-duplicates insert keyed (bins_version, bin_key), re-read confirms; a retry is a no-op; a lost row throws', async () => {
  const flips = [{ binKey: KEY, oldStatus: null, newStatus: 'live', reason: 'baseline' }];
  const db = flipsDb();
  assert.deepEqual(await writeBinFlips(flips, { binsVersion: 'v', builtAt: 't' }, db), { written: 1 });
  await writeBinFlips(flips, { binsVersion: 'v', builtAt: 't' }, db);
  assert.equal(db.rows.length, 1);
  assert.deepEqual(db.upserts[0], { onConflict: 'bins_version,bin_key', ignoreDuplicates: true });
  assert.deepEqual(db.rows[0], { id: 1, bin_key: KEY, old_status: null, new_status: 'live', reason: 'baseline', bins_version: 'v', built_at: 't' });
  assert.deepEqual(await writeBinFlips([], { binsVersion: 'v', builtAt: 't' }, db), { written: 0 });
  await assert.rejects(writeBinFlips(flips, { binsVersion: 'w', builtAt: 't' }, flipsDb({ dropKeys: [KEY] })), /not stored/);
});

test("writeBins stores the caller's builtAt (flips and bins share one build time)", async () => {
  const rows = [];
  const c = {
    from: () => ({
      upsert: async (r) => {
        rows.push(r);
        return { error: null };
      },
      select: () => ({ order: () => ({ limit: async () => ({ data: [{ version: 'v' }], error: null }) }) }),
    }),
  };
  assert.deepEqual(await writeBins({ version: 'v', bins: [], sampleCount: 0, marketCount: 0, config: {}, builtAt: '2027-01-01T03:30:00.000Z' }, c), {
    builtAt: '2027-01-01T03:30:00.000Z',
  });
  assert.equal(rows[0].built_at, '2027-01-01T03:30:00.000Z');
});

// ── display + migration statics ─────────────────────────────────────────────────────────────────────────────
test("bandLabel names a band from its bins' own bands", () => {
  assert.equal(bandLabel(0, CONFIG.bands), '0–1%');
  assert.equal(bandLabel(5, CONFIG.bands), '7.5–10%');
  assert.equal(bandLabel(15, CONFIG.bands), '92.5–95%');
  assert.equal(bandLabel(19, CONFIG.bands), '99–100%');
  assert.equal(bandLabel(0, CONFIG_V1.bands), '0–5%');
  assert.equal(bandLabel(20, CONFIG.bands), null);
  assert.equal(bandLabel(null, CONFIG.bands), null);
});

const sql = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
    .replace(/--.*$/gm, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
const UP = sql('supabase/migrations/0032_calibration_v2.sql');
const DOWN = sql('supabase/migrations/0032_calibration_v2_down.sql');

test('0032: flip log is insert-only for service_role, unique per (bins_version, bin_key), RLS on, no client grants', () => {
  assert.match(
    UP,
    /create table if not exists public\.calibration_bin_flips \( id bigserial primary key, bin_key text not null, old_status text check \(old_status in \('live', 'unconfirmed', 'collecting'\)\), new_status text not null check \(new_status in \('live', 'unconfirmed', 'collecting'\)\), reason text not null check \(reason in \('baseline', 'bias_confirmed', 'n_below_min', 'bias_not_repeated'\)\), bins_version text not null, built_at timestamptz not null, logged_at timestamptz not null default now\(\), unique \(bins_version, bin_key\) \);/,
  );
  assert.match(UP, /alter table public\.calibration_bin_flips enable row level security;/);
  assert.doesNotMatch(UP, /create policy/);
  assert.match(UP, /revoke all on public\.calibration_bin_flips from public, anon, authenticated;/);
  assert.match(UP, /revoke update, delete, truncate on public\.calibration_bin_flips from service_role;/);
  assert.match(UP, /grant select, insert on public\.calibration_bin_flips to service_role;/);
  assert.match(UP, /grant usage, select on sequence public\.calibration_bin_flips_id_seq to service_role;/);
  assert.doesNotMatch(UP, /grant [^;]* to [^;]*\b(anon|authenticated|public)\b/);
  assert.deepEqual(EXPECTED.calibration_bin_flips, {});
});

test('0032: the RPC takes the bands, returns the columns the store reads, is service-role only; ends with the ledger row', () => {
  assert.match(
    UP,
    /create or replace function public\.calibration_aggregates_v2\(p_bands numeric\[\]\) returns table \(category text, band int, horizon text, split text, n bigint, k bigint, sum_price_micros bigint, clusters bigint, sum_m2 bigint, sum_k2 bigint, sum_mk bigint\) language plpgsql stable security invoker set search_path = ''/,
  );
  assert.match(UP, /raise exception 'calibration_aggregates_v2: p_bands must rise strictly from 0 to 1, got %', p_bands;/);
  assert.match(UP, /from public\.calibration_samples x where x\.price > 0\.002 and x\.price < 0\.998/);
  assert.doesNotMatch(UP, /x\.band\b/); // the stored v1 band column is never read
  assert.match(UP, /revoke execute on function public\.calibration_aggregates_v2\(numeric\[\]\) from public, anon, authenticated;/);
  assert.match(UP, /grant execute on function public\.calibration_aggregates_v2\(numeric\[\]\) to service_role;/);
  assert.match(
    UP,
    /notify pgrst, 'reload schema'; insert into public\.schema_migrations \(version, name, checksum\) values \('0032', '0032_calibration_v2', '[0-9a-f]{64}'\) on conflict \(version\) do nothing;\s*$/,
  );
  assert.deepEqual(PROBES['0032'], { kind: 'function', fn: 'calibration_aggregates_v2' });
});

test('0032 down: drops the RPC and the flip log, reloads, removes its ledger row', () => {
  assert.equal(
    DOWN.trim(),
    "drop function if exists public.calibration_aggregates_v2(numeric[]); drop table if exists public.calibration_bin_flips; notify pgrst, 'reload schema'; delete from public.schema_migrations where version = '0032';",
  );
});

test('the sampler keeps writing the stored band column with the v1 bands (CHECK 0..11)', async () => {
  const { sampleMarket } = await import('../core/calibration/sample.js');
  const hist = [{ t: Date.parse('2025-03-24T00:00:05Z') / 1000, p: 0.047 }];
  const m = {
    id: 'x',
    outcomes: '["Yes", "No"]',
    outcomePrices: '["0", "1"]',
    closedTime: '2025-03-31 18:00:51+00',
    endDate: '2025-03-31T12:00:00Z',
    volumeNum: 25000,
    clobTokenIds: '["y", "n"]',
  };
  const { samples } = sampleMarket(m, hist, { category: 'crypto' });
  assert.equal(samples.length, 1);
  assert.equal(samples[0].band, 0); // v1 band 0 (0–5¢); v2 would say 3
  assert.equal(bandOf(0.047), 3);
});

// ── parent rulings 2026-12-18: tail asks never rated; a missed monthly review is RED ─────────────────────────────
test('an ask whose implied YES is in an excluded tail is never rated: detection, prefilter and gate agree', () => {
  // a sub-cent 'over' bin (sports|0|H1-like) whose mean (0.53¢) is within ½ band of a 0.1¢ ask
  const SUB = { n: 747, k: 15, rate: 0.0201, lo: 0.0122, hi: 0.0329, meanPrice: 0.0053, direction: 'over' };
  const live = { 'sports|0|H2': SUB };
  const sc = { ...cand, marketId: 'score', category: 'sports' };
  const yesBook = (p) => new Map([['y', { asks: [{ price: String(p), size: '1000' }] }]]);
  const run = (p) => detectCalibration(sc, yesBook(p), { liveBins: live, binsVersion: 'v2', now: NOW, feeFnOf: () => zeroFee, feeInfoOf: () => info }, CONFIG);
  assert.equal(inExcludedTail(0.002, CONFIG), true);
  assert.equal(inExcludedTail(0.0021, CONFIG), false);
  assert.equal(inExcludedTail(0.998, CONFIG), true);
  assert.equal(inExcludedTail(0.001, ratingConfigOf(null)), false); // v1 bins never excluded tails
  // 0.1¢ and exactly 0.2¢: no signal although bound, direction and the ½-band gap all pass; 0.3¢: rated
  assert.equal(nearBinMean(0.001, SUB, { ...CONFIG, tailExclusion: undefined }, 0), true);
  assert.deepEqual(run(0.001), []);
  assert.deepEqual(run(0.002), []);
  assert.equal(run(0.003).length, 1);
  // the walk stops at the first tail level (a deeper level can't re-enter: asks ascend)
  assert.equal(
    walkSide({
      ladder: [
        { price: 0.002, size: 5 },
        { price: 0.003, size: 5 },
      ],
      side: 'YES',
      band: 0,
      bin: SUB,
      feeFn: zeroFee,
      cfg: CONFIG,
    }),
    null,
  );
  // NO side: a NO ask of 99.9¢ implies YES 0.1¢ (in the tail) — never rated
  const UNDER = { ...SUB, direction: 'under', lo: 0, hi: 0.001, meanPrice: 0.0005 };
  assert.deepEqual(
    detectCalibration(
      sc,
      noBook([[0.999, 1000]]),
      { liveBins: { 'sports|0|H2': UNDER }, binsVersion: 'v2', now: NOW, feeFnOf: () => zeroFee, feeInfoOf: () => info },
      CONFIG,
    ),
    [],
  );
  // prefilter
  const opts = { now: NOW, feeFnOfMarket: () => zeroFee, feeIndexOf: () => 0 };
  const mk = (ask) => [
    {
      id: 'e',
      tags: ['Sports'],
      markets: [{ id: 'm', question: 'Q', endDate: END, outcomes: '["Yes", "No"]', volumeNum: 50_000, clobTokenIds: ['y', 'n'], bestAsk: ask }],
    },
  ];
  assert.equal(findCandidates(mk(0.001), live, opts, CONFIG).candidates.length, 0);
  assert.equal(findCandidates(mk(0.003), live, opts, CONFIG).candidates.length, 1);
  // gate: a signal forged at 0.1¢ (rated without the tail rule) is flagged
  const [forged] = detectCalibration(
    sc,
    yesBook(0.001),
    { liveBins: live, binsVersion: 'v2', now: NOW, feeFnOf: () => zeroFee, feeInfoOf: () => info },
    { ...CONFIG, tailExclusion: undefined },
  );
  const bins = { config: ownerKnobs(CONFIG), bins: new Map([['sports|0|H2', { key: 'sports|0|H2', status: 'live', ...SUB }]]) };
  assert.match(checkSignal(forged, { binsOfVersion: bins, rowId: forged.id }).failures.join(), /excluded tail/);
  const [ok] = run(0.003);
  assert.deepEqual(checkSignal(ok, { binsOfVersion: bins, rowId: ok.id }).failures, []);
  // the universe carries the tails in cal.knobs, so the scan rates with them
  assert.deepEqual(ratingConfigOf(ratingKnobsOf(ownerKnobs(CONFIG))).tailExclusion, CONFIG.tailExclusion);
  assert.equal(ratingConfigOf(null).tailExclusion, undefined);
});

test('monthly review gate: RED from the 2nd 06:00 UTC when v2 was live before the month and no build ran on the 1st', () => {
  const at = (iso) => Date.parse(iso);
  const day1 = [{ version: 'r1', built_at: '2027-01-01T03:31:00Z' }];
  const late = [{ version: 'x', built_at: '2027-01-02T03:31:00Z' }];
  const base = { latestIsV2: true, v2BeforeMonth: true };
  assert.deepEqual(checkMonthlyReview({ ...base, now: at('2027-01-15T00:00:00Z'), reviewBuilds: day1 }).failures, []);
  assert.match(checkMonthlyReview({ ...base, now: at('2027-01-15T00:00:00Z'), reviewBuilds: late }).failures.join(), /2027-01-01.*missed/);
  assert.match(checkMonthlyReview({ ...base, now: at('2027-01-02T06:00:00Z'), reviewBuilds: [] }).failures.join(), /missed/);
  assert.deepEqual(checkMonthlyReview({ ...base, now: at('2027-01-02T05:59:59Z'), reviewBuilds: [] }).failures, []); // not due yet
  assert.deepEqual(checkMonthlyReview({ ...base, v2BeforeMonth: false, now: at('2027-01-15T00:00:00Z'), reviewBuilds: [] }).failures, []); // baseline month
  assert.deepEqual(checkMonthlyReview({ ...base, latestIsV2: false, now: at('2027-01-15T00:00:00Z'), reviewBuilds: [] }).failures, []); // v1
});

test('/how-it-works explains tails, clustering and the monthly review from the same config', () => {
  const page = readFileSync(new URL('../app/(public)/how-it-works/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /CONFIG\.tailExclusion\.atOrBelow \* 100/);
  assert.match(page, /widened to count them as fewer independent observations/);
  assert.match(page, /once a month, on the 1st; every switch is logged/);
});

// ── PR 4.1 × PR 4.2: v2 bins with the top-up fee rule, and the four replay combinations ───────────────────────────
test('v2 bins + top-up fees: a NO ask implying 4.7¢ in the 3–5¢ band, hand-computed; the gate replays all four rule combinations', async () => {
  const { feeFnFromSchedule } = await import('../lib/ingest/fees.mjs');
  const INFO5 = { feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } };
  const fee5 = feeFnFromSchedule(INFO5);
  // NO ask p = .953 (implied YES .047, v2 band 3 = 3–5¢, mean 3.8¢ → .9¢ away: inside ½ band)
  // USDC fee .05·.953·.047 = .00223955; share fee f_s = .05·.047 = .00235 → keep .99765
  // bound 1 − hi = .975; level rated while .975 − (.953 + .00223955)/.99765 = +.0175103 > 0
  // buy 1000, deliver 997.65; perShareCost 953/997.65 = .955245; perShareFee 2.23955/997.65 = .002245
  // evShareFee = .99 − .955245 = .034755; evUsdcFee = .034755 − .002245 = .032510 = evPerShare; edgeAtBound = .975 − .955245 − .002245 = .017510
  const [s, ...rest] = detectCalibration(
    cand,
    noBook([[0.953, 1000]]),
    { liveBins: { 'crypto|3|H2': B3 }, binsVersion: 'v2', now: NOW, feeFnOf: () => fee5, feeInfoOf: () => INFO5 },
    CONFIG,
  );
  assert.equal(rest.length, 0);
  assert.equal(s.binKey, 'crypto|3|H2');
  assert.equal(s.feeModel, 'worst_of_two_topup');
  assert.equal(s.buyShares, 1000);
  near(s.shares, 997.65, 1e-6);
  near(s.perShareCost, 0.955245, 1e-6);
  near(s.perShareFee, 0.002245, 1e-6);
  near(s.evShareFee, 0.034755, 1e-6);
  near(s.evUsdcFee, 0.03251, 1e-6);
  near(s.evPerShare, 0.03251, 1e-6);
  near(s.edgeAtBound, 0.01751, 1e-6);
  assert.deepEqual(validateSignal(s), { ok: true });
  // the top-up bound is stricter than the USDC-only one:
  const tighter = { ...B3, hi: 0.0426 }; // bound .9574: USDC-only .9574 − .955240 = +.00216; top-up .9574 − .957489 = −.00009 → not rated
  assert.ok(walkSide({ ladder: [{ price: 0.953, size: 1 }], side: 'NO', band: 3, bin: tighter, feeFn: fee5, cfg: CONFIG }));
  assert.equal(walkSide({ ladder: [{ price: 0.953, size: 1 }], side: 'NO', band: 3, bin: tighter, feeFn: fee5, cfg: CONFIG, topUp: true }), null);

  const binsV2 = { config: ownerKnobs(CONFIG), bins: new Map([['crypto|3|H2', { key: 'crypto|3|H2', status: 'live', ...B3 }]]) };
  // (1) v2 bins × 4.2 rule
  assert.deepEqual(checkSignal(s, { binsOfVersion: binsV2, rowId: s.id }).failures, []);
  assert.ok(checkSignal({ ...s, buyShares: 997.65 }, { binsOfVersion: binsV2 }).failures.some((f) => /replay buyShares/.test(f)));
  // (2) v2 bins × pre-4.2 rule (USDC only, 1000 held): EV .99 − .953 − .00223955 = .03476045, bound .01976045
  const old = { ...s, shares: 1000, perShareCost: 0.953, perShareFee: 0.00224, evPerShare: 0.03476, netPerShare: 0.03476, edgeAtBound: 0.01976 };
  for (const k of ['feeModel', 'evUsdcFee', 'evShareFee', 'buyShares']) delete old[k];
  assert.deepEqual(validateSignal(old), { ok: true });
  assert.deepEqual(checkSignal(old, { binsOfVersion: binsV2 }).failures, []);
  // (3) v1 bins × 4.2 rule and (4) v1 bins × pre-4.2 rule: YES at .90 in v1 band 10 (90–95%), mean .91 (1¢ guard)
  const V1BIN = { n: 500, k: 475, rate: 0.95, lo: 0.93, hi: 0.966, meanPrice: 0.91, direction: 'over' };
  const sportsCand = { ...cand, marketId: 'v1m', category: 'sports' };
  const [s1] = detectCalibration(
    sportsCand,
    new Map([['y', { asks: [{ price: '0.9', size: '100' }] }]]),
    { liveBins: { 'sports|10|H2': V1BIN }, binsVersion: 'v1', now: NOW, feeFnOf: () => fee5, feeInfoOf: () => INFO5 },
    ratingConfigOf(null),
  );
  assert.equal(s1.band, 10);
  assert.equal(s1.feeModel, 'worst_of_two_topup');
  const binsV1 = { config: ownerKnobs(CONFIG_V1), bins: new Map([['sports|10|H2', { key: 'sports|10|H2', status: 'live', ...V1BIN }]]) };
  assert.deepEqual(checkSignal(s1, { binsOfVersion: binsV1, rowId: s1.id }).failures, []);
  const old1 = { ...s1, shares: 100, perShareCost: 0.9, perShareFee: 0.0045, evPerShare: 0.0455, netPerShare: 0.0455, edgeAtBound: 0.0255 };
  for (const k of ['feeModel', 'evUsdcFee', 'evShareFee', 'buyShares']) delete old1[k];
  assert.deepEqual(checkSignal(old1, { binsOfVersion: binsV1 }).failures, []);
  // a v1-banded signal read against v2 bins (or vice versa) never replays
  assert.ok(checkSignal(s1, { binsOfVersion: { ...binsV1, config: ownerKnobs(CONFIG) } }).failures.length > 0);
});
