// core/calibration/category.js — event tags -> calibration category. Pure, no I/O.
// One rule for every era (design §4.3): event tags only, case-insensitive exact label match,
// categories tried in config precedence order; nothing matched -> 'other' (counted by callers, never guessed).
import CONFIG from './config.json' with { type: 'json' };
import CONFIG_V1 from './config-v1.json' with { type: 'json' };

export { CONFIG, CONFIG_V1 };

const indexCache = new WeakMap();
function tagIndex(cfg) {
  let idx = indexCache.get(cfg);
  if (!idx) {
    idx = cfg.categories.map((c) => ({ id: c.id, tags: new Map(c.tags.map((t) => [t.toLowerCase(), t])) }));
    indexCache.set(cfg, idx);
  }
  return idx;
}

/** Normalise gamma tags (objects {label, slug, ...} or strings) to trimmed label strings. */
export function tagLabels(tags) {
  if (!Array.isArray(tags)) return [];
  const out = [];
  for (const t of tags) {
    const l = typeof t === 'string' ? t : (t && typeof t === 'object' ? (t.label ?? t.slug) : null);
    if (typeof l === 'string' && l.trim()) out.push(l.trim());
  }
  return out;
}

/** @returns {{category: string, matched: string|null}} */
export function categoryOfTags(tags, cfg = CONFIG) {
  const labels = tagLabels(tags).map((l) => l.toLowerCase());
  for (const c of tagIndex(cfg)) {
    for (const l of labels) if (c.tags.has(l)) return { category: c.id, matched: c.tags.get(l) };
  }
  return { category: 'other', matched: null };
}

// Every hashed knob, in order. A key is included only when the config defines it, so the v1 knobs record (frozen
// config-v1.json) hashes exactly as it did before v2, and v2 adds its own keys.
const KNOB_KEYS = Object.freeze([
  'startDate', 'splitDate', 'minN', 'historyMinVolume', 'z', 'horizons', 'bands', 'categories', 'maxGapFromBinMean',
  'methodologyVersion', 'tailExclusion', 'interval', 'statusReview', 'maxGapBandFraction',
]);

/** The constants hashed into the bins version: a change to any of them (incl. a tag list) is a new version.
 * @param {any} [cfg] a v2 config.json or the frozen v1 config-v1.json
 * @returns {Record<string, any>} */
export function ownerKnobs(cfg = CONFIG) {
  const out = {};
  for (const k of KNOB_KEYS) if (cfg[k] !== undefined) out[k] = cfg[k];
  return out;
}

/** Hashed knobs that rate signals but play no part in building bins (buildBins never reads them). A stored bins
 *  version built before one of these changed still reproduces from its aggregates under its own stored knobs. */
export const SIGNAL_ONLY_KNOBS = Object.freeze(['maxGapFromBinMean', 'maxGapBandFraction']);

/** True when a stored bins knobs record (calibration_bins.config) was built by calibration methodology v2+. */
export const isV2Knobs = (knobs) => typeof knobs?.methodologyVersion === 'string' && !knobs.methodologyVersion.startsWith('1.');

/** The knobs a rating needs from a stored bins version: its bands, its price-gap rule, its methodology version. */
export function ratingKnobsOf(storedKnobs) {
  if (isV2Knobs(storedKnobs)) {
    return {
      methodologyVersion: storedKnobs.methodologyVersion, bands: storedKnobs.bands, maxGapBandFraction: storedKnobs.maxGapBandFraction,
      tailExclusion: storedKnobs.tailExclusion,
    };
  }
  // v1 (no methodologyVersion): v1 bands; the 1¢ stopgap unless the stored row carries its own value
  return { bands: storedKnobs?.bands ?? CONFIG_V1.bands, maxGapFromBinMean: storedKnobs?.maxGapFromBinMean ?? CONFIG_V1.maxGapFromBinMean };
}

/**
 * The config to RATE with against one stored bins version: the code's eligibility/walk knobs, but the bins' own
 * bands and price-gap rule (a v1 bins row keeps being rated with v1 bands and the 1¢ guard until a v2 build replaces
 * it). `knobs` may be a stored bins config or a ratingKnobsOf() record; absent -> v1 (a universe written before v2).
 */
export function ratingConfigOf(knobs, base = CONFIG) {
  const r = ratingKnobsOf(knobs);
  /** @type {any} */
  const out = { ...base, bands: r.bands, methodologyVersion: r.methodologyVersion ?? null };
  delete out.maxGapBandFraction;
  delete out.maxGapFromBinMean;
  delete out.tailExclusion; // v1 bins never excluded tails: only a v2 bins row's own limits apply
  if (r.tailExclusion !== undefined) out.tailExclusion = r.tailExclusion;
  if (r.maxGapBandFraction !== undefined) out.maxGapBandFraction = r.maxGapBandFraction;
  if (r.maxGapFromBinMean !== undefined) out.maxGapFromBinMean = r.maxGapFromBinMean;
  return out;
}
