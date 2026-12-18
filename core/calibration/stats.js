// core/calibration/stats.js — Wilson interval, price band, horizon. Pure, no I/O.
import CONFIG from './config.json' with { type: 'json' };

/** Wilson score interval for k successes in n trials, clamped to [0, 1]. n must be > 0. */
export function wilson(k, n, z = CONFIG.z) {
  if (!(Number.isFinite(n) && n > 0)) throw new RangeError(`wilson: n must be > 0 (got ${n})`);
  if (!(Number.isFinite(k) && k >= 0 && k <= n)) throw new RangeError(`wilson: k must be in [0, n] (got ${k}/${n})`);
  const p = k / n;
  const z2 = z * z;
  const d = 1 + z2 / n;
  const c = (p + z2 / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d;
  const clamp = (x) => Math.min(1, Math.max(0, x));
  // the raw formula gives -2.8e-17 at k=0 and 0.9999999999999999 at k=n: snap the exact ends
  return { lo: k === 0 ? 0 : clamp(c - h), hi: k === n ? 1 : clamp(c + h) };
}

/**
 * Wilson interval at an anchor-date-clustered effective sample size (calibration v2; design note
 * notes/2026-12-quant-v2-design-active.md §4.1). Input: one aggregate {n, k, clusters, sumM2, sumK2, sumMK} — n samples,
 * k YES, G = clusters distinct anchor dates, and per-date sums Σm², Σk², Σmk (m = samples on the date, k = YES on it).
 *   p = k/n;  V_cl = G/(G−1) · (Σk² − 2p·Σmk + p²·Σm²) / n²   (cluster-robust variance of the ratio estimator)
 *   deff = max(1, V_cl / (p(1−p)/n));  n_eff = n / deff;  Wilson at p with n_eff.
 * p = 0 or 1 -> deff 1 (no spread to measure). G < 2 with 0 < p < 1 -> n_eff = 1 (one cluster: no independence).
 * deff is floored at 1: never narrower than the iid Wilson. Exact ends snap like wilson().
 * @returns {{lo:number, hi:number, deff:number, nEff:number}}
 */
export function wilsonDeff({ n, k, clusters, sumM2, sumK2, sumMK }, z = CONFIG.z) {
  if (!(Number.isFinite(n) && n > 0)) throw new RangeError(`wilsonDeff: n must be > 0 (got ${n})`);
  if (!(Number.isFinite(k) && k >= 0 && k <= n)) throw new RangeError(`wilsonDeff: k must be in [0, n] (got ${k}/${n})`);
  for (const [name, v] of [['clusters', clusters], ['sumM2', sumM2], ['sumK2', sumK2], ['sumMK', sumMK]]) {
    if (!(Number.isFinite(v) && v >= 0)) throw new RangeError(`wilsonDeff: ${name} must be a number >= 0 (got ${v})`);
  }
  const p = k / n;
  let deff = 1;
  if (k > 0 && k < n) {
    if (clusters < 2) deff = n;
    else {
      const ss = sumK2 - 2 * p * sumMK + p * p * sumM2; // Σ (k_c − p·m_c)²
      const vCl = (clusters / (clusters - 1)) * Math.max(0, ss) / (n * n);
      const vSrs = (p * (1 - p)) / n;
      deff = Math.max(1, vCl / vSrs);
    }
  }
  const nEff = n / deff;
  const z2 = z * z;
  const d = 1 + z2 / nEff;
  const c = (p + z2 / (2 * nEff)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / nEff + z2 / (4 * nEff * nEff))) / d;
  const clamp = (x) => Math.min(1, Math.max(0, x));
  return { lo: k === 0 ? 0 : clamp(c - h), hi: k === n ? 1 : clamp(c + h), deff, nEff };
}

/** Band index 0..(bands − 2) of a YES price (lower bound inclusive; the last band includes 1.0); null when out of range.
 * @param {any} p @param {{bands: number[]}} [cfg] */
export function bandOf(p, cfg = CONFIG) {
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) return null;
  const b = cfg.bands;
  for (let i = 0; i < b.length - 1; i++) if (p < b[i + 1]) return i;
  return b.length - 2; // p === 1
}

/** Horizon id for a (possibly fractional) number of days to endDate; null outside 0..60. */
export function horizonOfDays(days, cfg = CONFIG) {
  if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) return null;
  const d = Math.floor(days);
  for (const h of cfg.horizons) if (d >= h.minDays && d <= h.maxDays) return h.id;
  return null;
}
