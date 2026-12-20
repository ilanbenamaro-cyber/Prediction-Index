// core/calibration/bins.js — samples -> integer aggregates -> versioned bins with the out-of-sample live gate.
// Pure, no I/O. A bin shows a rate ONLY when live (design §4.3/§4.4, D16): collecting = n below minimum in either
// half; unconfirmed = the train bias is absent or not repeated in the same direction on the test half.
//
// Two methodologies live here:
//   v1 (aggregateSamples / buildBins, frozen knobs config-v1.json): 12 bands from the stored `band` column, iid
//      Wilson, status recomputed every build. Kept to re-verify stored v1 bins and as the refresh fallback while the
//      v2 RPC is missing (deploy order).
//   v2 (aggregateSamplesV2 / buildBinsV2, config.json methodologyVersion 2.x; design notes/2026-12-quant-v2-design-
//      active.md §4.1): 20 bands from the sample PRICE, tails excluded, Wilson at the anchor-date-clustered effective
//      n, and status reviewed only on the 1st of a month (UTC); other builds hold the previous status.
import { createHash } from 'node:crypto';
import { canonicalJson } from '../edges/detect.js';
import { wilson, wilsonDeff, bandOf } from './stats.js';
import { ownerKnobs } from './category.js';
import CONFIG from './config.json' with { type: 'json' };
import CONFIG_V1 from './config-v1.json' with { type: 'json' };

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export const binKey = (category, band, horizon) => `${category}|${band}|${horizon}`;

/** JS twin of the SQL RPC calibration_aggregates(): integer price sums so versions are reproducible. */
export function aggregateSamples(samples) {
  const m = new Map();
  for (const s of samples) {
    const key = `${binKey(s.category, s.band, s.horizon)}|${s.split}`;
    let a = m.get(key);
    if (!a) m.set(key, (a = { category: s.category, band: s.band, horizon: s.horizon, split: s.split, n: 0, k: 0, sumPriceMicros: 0 }));
    a.n += 1;
    a.k += s.outcome;
    a.sumPriceMicros += Math.round(s.price * 1e6);
  }
  return [...m.values()];
}

function half(a) {
  if (!a || !(a.n > 0)) return { n: 0, k: 0, rate: null, lo: null, hi: null, meanPrice: null };
  const { lo, hi } = wilson(a.k, a.n);
  return { n: a.n, k: a.k, rate: a.k / a.n, lo, hi, meanPrice: a.sumPriceMicros / 1e6 / a.n };
}

/** 'over' = resolved YES more often than priced (interval above the mean price); 'under' = less often. */
const directionOf = (h) => (h.n === 0 ? null : h.lo > h.meanPrice ? 'over' : h.hi < h.meanPrice ? 'under' : null);

const normAgg = (a) => ({
  category: String(a.category), band: Number(a.band), horizon: String(a.horizon), split: String(a.split),
  n: Number(a.n), k: Number(a.k), sumPriceMicros: Number(a.sumPriceMicros),
});

export function buildBins(aggs, cfg = CONFIG_V1) {
  const norm = aggs.map(normAgg).sort((x, y) => {
    const kx = `${binKey(x.category, x.band, x.horizon)}|${x.split}`;
    const ky = `${binKey(y.category, y.band, y.horizon)}|${y.split}`;
    return kx < ky ? -1 : kx > ky ? 1 : 0;
  });
  const by = new Map(norm.map((a) => [`${binKey(a.category, a.band, a.horizon)}|${a.split}`, a]));
  const cats = [...cfg.categories.map((c) => c.id), 'other'];
  const bins = [];
  for (const category of cats) {
    for (let band = 0; band < cfg.bands.length - 1; band++) {
      for (const { id: horizon } of cfg.horizons) {
        const key = binKey(category, band, horizon);
        const ta = by.get(`${key}|train`), sa = by.get(`${key}|test`);
        const train = half(ta), test = half(sa);
        const n = train.n + test.n, k = train.k + test.k;
        let status = 'collecting';
        if (train.n >= cfg.minN && test.n >= cfg.minN) {
          const dt = directionOf(train), ds = directionOf(test);
          status = dt !== null && dt === ds ? 'live' : 'unconfirmed';
        }
        const bin = { key, category, band, horizon, status, n, k, rate: null, lo: null, hi: null, meanPrice: null, direction: null, train, test };
        if (status === 'live') {
          const { lo, hi } = wilson(k, n);
          bin.rate = k / n;
          bin.lo = lo;
          bin.hi = hi;
          bin.meanPrice = ((ta?.sumPriceMicros ?? 0) + (sa?.sumPriceMicros ?? 0)) / 1e6 / n;
          bin.direction = directionOf(train);
        }
        bins.push(bin);
      }
    }
  }
  return { version: versionOf(norm, ownerKnobs(cfg)), bins };
}

const versionOf = (sortedNormAggs, knobs) => sha256(canonicalJson({ aggs: sortedNormAggs, knobs })).slice(0, 16);

/** The bins version for these aggregates under an explicit knobs record (e.g. a stored bins row's `config`). */
export function binsVersionOf(aggs, knobs) {
  const norm = aggs.map(normAgg);
  const k = (a) => `${binKey(a.category, a.band, a.horizon)}|${a.split}`;
  norm.sort((x, y) => (k(x) < k(y) ? -1 : k(x) > k(y) ? 1 : 0));
  return versionOf(norm, knobs);
}

/** The live subset as the compact record the scan carries: { [key]: {n,k,rate,lo,hi,meanPrice,direction} }.
 *  @returns {Record<string, {n:number, k:number, rate:number, lo:number, hi:number, meanPrice:number, direction:any}>} */
export function liveBinsOf(bins) {
  /** @type {Record<string, {n:number, k:number, rate:number, lo:number, hi:number, meanPrice:number, direction:any}>} */
  const out = {};
  for (const b of bins) {
    if (b.status === 'live' && b.rate != null) out[b.key] = { n: b.n, k: b.k, rate: b.rate, lo: b.lo, hi: b.hi, meanPrice: b.meanPrice, direction: b.direction };
  }
  return out;
}

// ── calibration v2 ──────────────────────────────────────────────────────────────────────────────────────────────

export const SPLITS_V2 = Object.freeze(['train', 'test', 'all']);
const DAY1 = (ms) => new Date(ms).getUTCDate() === 1;

/** Is a sample's price inside the v2 tails? (The SQL RPC calibration_aggregates_v2 carries the same literals.) */
export function inTailsV2(price, cfg = CONFIG) {
  const t = cfg.tailExclusion;
  if (!t || !Number.isFinite(t.atOrBelow) || !Number.isFinite(t.atOrAbove)) throw new TypeError('calibration config: tailExclusion {atOrBelow, atOrAbove} required');
  return !(price > t.atOrBelow && price < t.atOrAbove);
}

/**
 * JS twin of the SQL RPC calibration_aggregates_v2(p_bands): tails excluded, band from the sample PRICE (never the
 * stored v1 `band` column), one row per (category, band, horizon, split) for split ∈ train | test | all, each with
 * n, k, the integer price sum, and the anchor-date cluster sums (clusters G, Σm², Σk², Σmk). Integers only, so the
 * bins version is reproducible between Postgres and JS.
 * @param {{category:string, horizon:string, split:string, price:number, outcome:number, anchorDate:string}[]} samples
 */
export function aggregateSamplesV2(samples, cfg = CONFIG) {
  const clusters = new Map(); // `${bin}|${split}|${anchorDate}` -> {m, k, spm}
  for (const s of samples) {
    const price = Number(s.price);
    if (inTailsV2(price, cfg)) continue;
    const band = bandOf(price, cfg);
    if (band === null) continue;
    const date = String(s.anchorDate).slice(0, 10);
    const micros = Math.round(price * 1e6);
    for (const split of [s.split, 'all']) {
      const key = `${binKey(s.category, band, s.horizon)}|${split}|${date}`;
      let c = clusters.get(key);
      if (!c) clusters.set(key, (c = { category: s.category, band, horizon: s.horizon, split, m: 0, k: 0, spm: 0 }));
      c.m += 1;
      c.k += Number(s.outcome);
      c.spm += micros;
    }
  }
  const rows = new Map();
  for (const c of clusters.values()) {
    const key = `${binKey(c.category, c.band, c.horizon)}|${c.split}`;
    let a = rows.get(key);
    if (!a) rows.set(key, (a = { category: c.category, band: c.band, horizon: c.horizon, split: c.split, n: 0, k: 0, sumPriceMicros: 0, clusters: 0, sumM2: 0, sumK2: 0, sumMK: 0 }));
    a.n += c.m;
    a.k += c.k;
    a.sumPriceMicros += c.spm;
    a.clusters += 1;
    a.sumM2 += c.m * c.m;
    a.sumK2 += c.k * c.k;
    a.sumMK += c.m * c.k;
  }
  return [...rows.values()];
}

const V2_FIELDS = ['n', 'k', 'sumPriceMicros', 'clusters', 'sumM2', 'sumK2', 'sumMK'];
const normAggV2 = (a) => {
  const o = { category: String(a.category), band: Number(a.band), horizon: String(a.horizon), split: String(a.split) };
  for (const f of V2_FIELDS) o[f] = Number(a[f]);
  return o;
};
const aggKeyV2 = (a) => `${binKey(a.category, a.band, a.horizon)}|${a.split}`;
const sortedNormV2 = (aggs) => aggs.map(normAggV2).sort((x, y) => (aggKeyV2(x) < aggKeyV2(y) ? -1 : aggKeyV2(x) > aggKeyV2(y) ? 1 : 0));

function halfV2(a) {
  if (!a || !(a.n > 0)) return { n: 0, k: 0, rate: null, lo: null, hi: null, meanPrice: null, clusters: 0, deff: null, nEff: null };
  const { lo, hi, deff, nEff } = wilsonDeff(a);
  return { n: a.n, k: a.k, rate: a.k / a.n, lo, hi, meanPrice: a.sumPriceMicros / 1e6 / a.n, clusters: a.clusters, deff, nEff };
}

/** Why a reviewed bin has the status it has (the flip log's reason). */
const reasonOf = (status) => (status === 'live' ? 'bias_confirmed' : status === 'collecting' ? 'n_below_min' : 'bias_not_repeated');

/**
 * Status plan for a v2 build (design note §4.1): 'baseline' when there is no prior bins row or it was built under
 * another calibration methodology version; 'review' when the build's UTC date is the 1st; else 'held' with the prior
 * bins' {status, direction} per key.
 * @param {null | {config?: object, bins: Map<string, object> | object[]}} prior latest stored bins record
 */
export function statusPlan(prior, nowMs, cfg = CONFIG) {
  if (!Number.isFinite(nowMs)) throw new TypeError('statusPlan: nowMs is required');
  if (!prior || prior.config?.methodologyVersion !== cfg.methodologyVersion) return { mode: 'baseline', held: null };
  if (DAY1(nowMs)) return { mode: 'review', held: null };
  return { mode: 'held', held: heldOf(prior.bins) };
}

const binList = (bins) => (bins instanceof Map ? [...bins.values()] : bins ?? []);
function heldOf(bins) {
  const held = new Map();
  for (const b of binList(bins)) held.set(b.key, { status: b.status, direction: b.direction ?? null });
  return held;
}

/** The plan a stored v2 bins row was built under (from its bins' statusBasis), for the gate's rebuild. */
export function planOfStoredBins(latest) {
  const list = binList(latest?.bins);
  const bases = new Set(list.map((b) => b.statusBasis));
  if (bases.size !== 1) return { mode: null, held: null, error: `bins carry ${bases.size} status bases (${[...bases].join(', ')})` };
  const mode = [...bases][0];
  if (!['baseline', 'review', 'held'].includes(mode)) return { mode: null, held: null, error: `unknown status basis ${mode}` };
  return { mode, held: mode === 'held' ? heldOf(list) : null };
}

const heldCanon = (plan) => (plan.mode === 'held'
  ? [...plan.held.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([key, h]) => [key, h.status, h.direction ?? null])
  : null);

const versionOfV2 = (sortedNormAggs, knobs, plan) => sha256(canonicalJson({ aggs: sortedNormAggs, knobs, status: { mode: plan.mode, held: heldCanon(plan) } })).slice(0, 16);

/** The v2 bins version for these aggregates under an explicit knobs record and status plan. */
export function binsVersionOfV2(aggs, knobs, plan) {
  return versionOfV2(sortedNormV2(aggs), knobs, plan);
}

/**
 * v2 bins: 6 categories × (bands − 1) × 3 horizons. Each half's interval (the live gate) and a live bin's served
 * interval are the clustered Wilson (wilsonDeff). In a 'held' plan the status and direction come from the prior
 * build (a key the prior lacked is 'collecting'); numbers are always recomputed. A held-live bin with no data shows
 * no rate (liveBinsOf skips it).
 * @returns {{version: string, bins: object[], mode: string}}
 */
export function buildBinsV2(aggs, cfg = CONFIG, plan = { mode: 'baseline', held: null }) {
  if (!['baseline', 'review', 'held'].includes(plan?.mode)) throw new TypeError(`buildBinsV2: bad plan mode ${plan?.mode}`);
  if (plan.mode === 'held' && !(plan.held instanceof Map)) throw new TypeError('buildBinsV2: a held plan needs a held Map');
  const norm = sortedNormV2(aggs);
  const by = new Map(norm.map((a) => [aggKeyV2(a), a]));
  const cats = [...cfg.categories.map((c) => c.id), 'other'];
  const bins = [];
  for (const category of cats) {
    for (let band = 0; band < cfg.bands.length - 1; band++) {
      for (const { id: horizon } of cfg.horizons) {
        const key = binKey(category, band, horizon);
        const train = halfV2(by.get(`${key}|train`)), test = halfV2(by.get(`${key}|test`));
        const all = by.get(`${key}|all`);
        let reviewStatus = 'collecting', reviewDirection = null;
        if (train.n >= cfg.minN && test.n >= cfg.minN) {
          const dt = directionOf(train), ds = directionOf(test);
          reviewStatus = dt !== null && dt === ds ? 'live' : 'unconfirmed';
          if (reviewStatus === 'live') reviewDirection = dt;
        }
        let status = reviewStatus, direction = reviewDirection;
        if (plan.mode === 'held') {
          const h = plan.held.get(key);
          status = h?.status ?? 'collecting';
          direction = status === 'live' ? (h?.direction ?? null) : null;
        }
        const n = all ? all.n : 0, k = all ? all.k : 0;
        const bin = {
          key, category, band, horizon, bandLo: cfg.bands[band], bandHi: cfg.bands[band + 1],
          status, statusBasis: plan.mode, reviewStatus,
          n, k, rate: null, lo: null, hi: null, meanPrice: null, direction: null, deff: null, nEff: null, clusters: all ? all.clusters : 0,
          train, test,
        };
        if (status === 'live' && n > 0) {
          const w = wilsonDeff(all);
          Object.assign(bin, { rate: k / n, lo: w.lo, hi: w.hi, deff: w.deff, nEff: w.nEff, meanPrice: all.sumPriceMicros / 1e6 / n, direction });
        }
        bins.push(bin);
      }
    }
  }
  return { version: versionOfV2(norm, ownerKnobs(cfg), plan), bins, mode: plan.mode };
}

/**
 * Flip-log rows for a v2 build: 'baseline' -> one row per live bin (old null); 'review' -> one row per bin whose
 * live-ness changed vs the prior bins (a key the prior lacked counts as not live); 'held' -> none.
 * @returns {{binKey:string, oldStatus:string|null, newStatus:string, reason:string}[]}
 */
export function binFlips(prior, bins, mode) {
  if (mode === 'held') return [];
  const out = [];
  if (mode === 'baseline') {
    for (const b of bins) if (b.status === 'live') out.push({ binKey: b.key, oldStatus: null, newStatus: 'live', reason: 'baseline' });
    return out;
  }
  if (mode !== 'review') throw new TypeError(`binFlips: bad mode ${mode}`);
  const before = new Map(binList(prior?.bins).map((b) => [b.key, b.status]));
  for (const b of bins) {
    const old = before.get(b.key) ?? 'collecting';
    if ((old === 'live') !== (b.status === 'live')) out.push({ binKey: b.key, oldStatus: old, newStatus: b.status, reason: reasonOf(b.status) });
  }
  return out;
}
