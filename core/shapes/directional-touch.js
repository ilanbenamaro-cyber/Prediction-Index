// core/shapes/directional-touch.js — "(LOW)/(HIGH) hit $X" or "reach / dip to $X" legs: P(price touches a level
// before expiry), not a settlement value. Checked BEFORE bucket and survival: touch legs also carry a `$`.
import { fetchTouchStatus, fetchTouchMeta } from '../fetch.js';

// A "(LOW)"/"(HIGH)" qualifier marks a directional TOUCH leg (P(price touches a level before expiry), not a
// settlement value). Neither touch nor bucket is a survival curve, so both route away from the ladder math
// (see notes/archive/MARKET-TYPES-PLAN.md).
const TOUCH_RE = /\((?:LOW|HIGH)\)/;
// Marker-less touch wording (gamma survey 2026-07-13, operator-approved rule): the crypto
// "what price will X hit" family words its legs "reach $N" (upside) / "dip to $N"
// (downside) with NO (HIGH)/(LOW) marker — 15 of 48 live multi-leg numeric events, all
// previously mis-shaped as survival. EXACTLY these two verb families; each must govern a
// money amount ($-adjacency: kills "reach the semifinals" / "launches reach space"), and
// classification additionally requires a ≥2-LEG QUORUM (kills one stray "hit $1m before
// GTA VI" leg flipping a categorical event — ladderShapeFromMarkets runs on EVERY
// multi-leg event). Bare "hit" is deliberately NOT a trigger: direction-ambiguous, and
// the live bare-hit events are same-level/multi-DEADLINE boards the touch math cannot
// express (see gotchas "deadline-ladder shape gap"). Do not add verbs not observed live.
const TOUCH_VERB_RE = /\b(?:reach|dip to)\s*\$\s*\d/i;

export const directionalTouch = Object.freeze({
  kind: 'directional_touch',
  route: 'text',
  // any (LOW)/(HIGH) leg, or the verb-worded quorum (≥2 legs, the pipeline's own usable-leg minimum) —
  // some() would let one stray verb leg reclassify a whole categorical/survival event
  matches: ({ questions }) => questions.some((qn) => TOUCH_RE.test(qn))
    || questions.filter((qn) => TOUCH_VERB_RE.test(qn)).length >= 2,
  stampsDerivedKind: true,
  /** History / rail headline: the implied touch range. */
  headline: 'touch_range',
  statusConfig: (slug) => ({ event_slug: slug }),
  fetchStatus: (config) => fetchTouchStatus(config),
  fetchMeta: (config) => fetchTouchMeta(config),
});
