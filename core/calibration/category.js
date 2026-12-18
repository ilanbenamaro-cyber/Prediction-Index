// core/calibration/category.js — event tags -> calibration category. Pure, no I/O.
// One rule for every era (design §4.3): event tags only, case-insensitive exact label match,
// categories tried in config precedence order; nothing matched -> 'other' (counted by callers, never guessed).
import CONFIG from './config.json' with { type: 'json' };

export { CONFIG };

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

/** The constants hashed into the bins version: a change to any of them (incl. a tag list) is a new version. */
export function ownerKnobs(cfg = CONFIG) {
  const { startDate, splitDate, minN, historyMinVolume, z, horizons, bands, categories, maxGapFromBinMean } = cfg;
  return { startDate, splitDate, minN, historyMinVolume, z, horizons, bands, categories, maxGapFromBinMean };
}

/** Hashed knobs that rate signals but play no part in building bins (buildBins never reads them). A stored bins
 *  version built before one of these changed still reproduces from its aggregates under its own stored knobs. */
export const SIGNAL_ONLY_KNOBS = Object.freeze(['maxGapFromBinMean']);
