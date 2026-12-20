// core/tail-mass.js — open-ended tail mass of a survival curve (methodology 1.17.0). Pure, no imports, so both the
// record builders (core/snapshot.js) and the display layer (lib/format-detail.mjs) read ONE definition (D3).
//
// The mean needs a value for the mass below the lowest rung and above the highest; nothing in the market says where
// that mass sits. When either open tail holds more than TAIL_MASS_MAX of the probability, any tail point picks the
// answer, so a GENERIC ladder publishes no mean (implied_mean null) and grades reliability LOW (tail_mass_unbounded).

export const TAIL_MASS_MAX = 0.2;

/** { below, above, lowest, highest } from a derived markets[] (adjusted P(>X)), or null when empty. */
export function tailMass(markets) {
  if (!Array.isArray(markets) || markets.length === 0) return null;
  const s = [...markets].sort((a, b) => a.threshold - b.threshold);
  const p = (m) => m.adjusted_prob ?? m.prob;
  const lo = s[0],
    hi = s[s.length - 1];
  return { below: 1 - p(lo), above: p(hi), lowest: lo, highest: hi };
}

/** True when either open tail holds more than TAIL_MASS_MAX. */
export const tailUnbounded = (t) => t != null && (t.below > TAIL_MASS_MAX || t.above > TAIL_MASS_MAX);
