// core/calibration/bins.js — samples -> integer aggregates -> 216 versioned bins with the out-of-sample live gate.
// Pure, no I/O. A bin shows a rate ONLY when live (design §4.3/§4.4, D16): collecting = n below minimum in either
// half; unconfirmed = the train bias is absent or not repeated in the same direction on the test half.
import { createHash } from 'node:crypto';
import { canonicalJson } from '../edges/detect.js';
import { wilson } from './stats.js';
import { ownerKnobs } from './category.js';
import CONFIG from './config.json' with { type: 'json' };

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

export function buildBins(aggs, cfg = CONFIG) {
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
    if (b.status === 'live') out[b.key] = { n: b.n, k: b.k, rate: b.rate, lo: b.lo, hi: b.hi, meanPrice: b.meanPrice, direction: b.direction };
  }
  return out;
}
