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

/** Band index 0..11 of a YES price (lower bound inclusive; the last band includes 1.0); null when out of range. */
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
