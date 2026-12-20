// lib/narrative-format.mjs — PURE, client-safe narrative sentences for the detail views (confidence synthesis,
// the per-shape narratives, jump and cross-signal sentences). Split out of lib/format-detail.mjs (PR 3.6: no source
// file over 600 lines; moved verbatim); format-detail re-exports every name for existing callers.
//
// Rule from now on (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed. Number and date
// primitives come from lib/fmt.mjs; a format module (this one, format-detail, detail-format) builds the sentences.
import { isProbKind } from './deadline-cdf-format.mjs';

// The 3×3 confidence synthesis. The two dimensions are independent, so the single closing sentence
// names the COMBINATION. Divergent cells (reliability ≠ liquidity) get a bespoke sentence — those are
// the genuinely-surprising states (e.g. HIGH reliability / LOW liquidity = the CT-Governor case: the
// number is trustworthy but you can't trade it). Aligned cells get a plain combined read. When only
// one half is known (legacy pre-0010 data), state that half and omit the other (never fabricate it).
const CONFIDENCE_SENTENCE = {
  'high/high': 'The displayed price is trustworthy and the market is liquid enough to trade at it.',
  'high/medium': 'The displayed price is trustworthy; liquidity is moderate.',
  'high/low': 'The displayed price is trustworthy, but thin liquidity may make it hard to actually trade at.',
  'medium/high': 'The market is deeply traded, but the displayed price carries some uncertainty.',
  'medium/medium': 'Moderate confidence in both the displayed price and its tradability.',
  'medium/low': 'The displayed price carries some uncertainty, and liquidity is thin.',
  'low/high': 'The market is deeply traded, but the displayed price itself is unreliable.',
  'low/medium': 'The displayed price is unreliable; liquidity is moderate.',
  'low/low': 'Low confidence in both the displayed price and its liquidity.',
};

/** One closing sentence synthesizing the reliability + liquidity tiers (the 3×3 above), or null when
 *  neither is known. With only one half known, names that half alone (legacy-data graceful). */
export function confidenceSentence(reliabilityTier = null, liquidityTier = null) {
  if (!reliabilityTier && !liquidityTier) return null;
  if (!reliabilityTier || !liquidityTier) {
    const known = reliabilityTier ? `Reliability is ${reliabilityTier}` : `Liquidity is ${liquidityTier}`;
    return `${known}.`;
  }
  return CONFIDENCE_SENTENCE[`${reliabilityTier}/${liquidityTier}`] ?? `Reliability is ${reliabilityTier}; liquidity is ${liquidityTier}.`;
}

/**
 * v1 ITEM 1: the deterministic detail narrative — current median (+ 30d/7d change when history
 * exists) + the mode bucket + the 25–75% band direction (when ≥30d) + confidence — one paragraph.
 * Display-only (built from the stored derived block + history-derived scalars; the pipeline's own
 * stored narrative is unchanged). Δ/band sentences are OMITTED, not dashed, when history is absent
 * — never "—" in prose.
 *   medianLabel   already-formatted headline (e.g. "$2.10T" / "> $1.4T")
 *   change30/7    signed headline change over the window in `unit`, or null (no history)
 *   mode          { prob, label } from modeBucket, or null
 *   bandDirection 'narrowing' | 'widening' | 'steady' | null (null when <30d history)
 *   reliabilityTier/liquidityTier 'high' | 'medium' | 'low' | null (the split confidence)
 *   resolvedLabel  when set, the market has RESOLVED — returns the resolved-aware variant
 *                  ("This market has resolved — ${resolvedLabel}." + final-month move, if any)
 *                  and skips the live-market consensus/band/confidence clauses entirely.
 *
 * @param {object} o
 * @param {string} o.medianLabel
 * @param {number|null} [o.change30]
 * @param {number|null} [o.change7]
 * @param {{prob:number,label:string}|null} [o.mode]
 * @param {'narrowing'|'widening'|'steady'|null} [o.bandDirection]
 * @param {string|null} [o.reliabilityTier]
 * @param {string|null} [o.liquidityTier]
 * @param {string} [o.unit]
 * @param {string|null} [o.resolvedLabel]
 * @returns {string}
 */
export function detailNarrative({
  medianLabel,
  change30 = null,
  change7 = null,
  mode = null,
  bandDirection = null,
  reliabilityTier = null,
  liquidityTier = null,
  unit = '',
  resolvedLabel = null,
}) {
  const dir = (x) => (x < 0 ? 'down' : 'up');
  const pfx = unit === '%' ? '' : '$'; // percent deltas read "down 0.20%", never "down $0.20%"
  if (resolvedLabel) {
    let s = `This market has resolved — ${resolvedLabel}.`;
    if (change30 != null && Number.isFinite(change30)) {
      s += ` The implied valuation moved ${dir(change30)} ${pfx}${Math.abs(change30).toFixed(2)}${unit} over its final month.`;
    }
    return s;
  }
  const parts = [];
  let s1 = `The market implies a median of ${medianLabel}`;
  const deltas = [];
  if (change30 != null && Number.isFinite(change30)) deltas.push(`${dir(change30)} ${pfx}${Math.abs(change30).toFixed(2)}${unit} over the past month`);
  if (change7 != null && Number.isFinite(change7)) deltas.push(`${dir(change7)} ${pfx}${Math.abs(change7).toFixed(2)}${unit} this week`);
  if (deltas.length) s1 += `, ${deltas.join(' and ')}`;
  parts.push(`${s1}.`);
  if (mode && mode.prob != null && mode.label) {
    parts.push(`The largest single concentration of probability (${Math.round(mode.prob * 100)}%) sits in the ${mode.label} range.`);
  }
  if (bandDirection === 'narrowing') parts.push('The 25–75% band is narrowing — the market is converging on a view.');
  else if (bandDirection === 'widening') parts.push('The 25–75% band is widening — the market is diverging on a view.');
  else if (bandDirection === 'steady') parts.push('The 25–75% band is steady — the market holds a settled view.');
  const conf = confidenceSentence(reliabilityTier, liquidityTier);
  if (conf) parts.push(conf);
  return parts.join(' ');
}

const DAY_MS = 86_400_000;

/**
 * v1 ITEM 1 (binary/touch/categorical propagation): the net change in a LEAN {date,value}[] headline
 * series over the last `days` — today's value minus the value of the row nearest `days` ago. The
 * non-ladder detail views already hold `hist.points` (the lean headline series), so this lets them
 * surface the movement dimension (Δ over a window) without re-reading the heavy record. Null below
 * 2 points or when no prior row exists. (Mirrors market-history.headlineChange, on the lean series.)
 */
export function pointChange(points, days) {
  const pts = (points ?? [])
    .filter((p) => p && p.value != null)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));
  if (pts.length < 2) return null;
  const today = pts[pts.length - 1];
  const ms = (d) => Date.parse(`${d}T00:00:00Z`);
  const targetMs = ms(today.date) - days * DAY_MS;
  const prior = pts.slice(0, -1).reduce((best, p) => (best == null || Math.abs(ms(p.date) - targetMs) < Math.abs(ms(best.date) - targetMs) ? p : best), null);
  return prior ? today.value - prior.value : null;
}

/** Magnitude-only percentage-points string for a probability delta (0..1 → N.Npp, no sign) — the
 *  direction is carried by the surrounding "up"/"down" word in the narratives. */
function ppMag(change) {
  return `${(Math.abs(change) * 100).toFixed(1)}pp`;
}

/**
 * Increment 4: the jump sentence appended to the narrative when a recent jump exists —
 * "The market moved sharply (+0.40T) on 2026-06-03 and has since stabilized / continued moving."
 * Empty when there is no recent jump. `kind` selects pp (binary/categorical) vs $value formatting.
 */
export function jumpNarrative(jump, kind, unit = '') {
  if (!jump || !jump.hasRecentJump || jump.jumpMagnitude == null) return '';
  const isProb = isProbKind(kind);
  const sign = jump.jumpMagnitude >= 0 ? '+' : '−';
  const mag = isProb ? `${sign}${Math.abs(jump.jumpMagnitude * 100).toFixed(1)}pp` : `${sign}$${Math.abs(jump.jumpMagnitude).toFixed(2)}${unit}`;
  const since = jump.stable ? 'stabilized' : 'continued moving';
  return `The market moved sharply (${mag}) on ${jump.jumpDate} and has since ${since}.`;
}

/**
 * Increment 5: a single cross-signal SYNTHESIS sentence — the narrative's closing conclusion that
 * reasons ACROSS signals (where they conflict or reinforce) rather than restating each. Takes the
 * already-derived signals (decoupled + testable) and returns the FIRST matching pattern by priority,
 * or null (no conflict → the base narrative is sufficient; <7d history → velocity not 'ok' → null).
 * This OWNS the closing sentence — including the jump case — so there is exactly one (the standalone
 * jump line from Increment 4 is no longer appended; the velocity card keeps the full jump state).
 *
 * @param {object} o
 * @param {{status?:string,trend?:string,change?:number,jump?:object}|null} [o.velocity]
 * @param {{status?:string,direction?:string}|null} [o.dispersion]
 * @param {'rising'|'falling'|'steady'|null} [o.confidenceTrend]
 * @param {'high'|'medium'|'low'|null} [o.currentConfidence]
 * @param {string} [o.kind]
 * @returns {string|null}
 */
export function synthesizeSignals({ velocity = null, dispersion = null, confidenceTrend = null, currentConfidence = null, kind = '' } = {}) {
  if (!velocity || velocity.status !== 'ok') return null; // need ≥7d to compare signals
  const isProb = isProbKind(kind);
  const change = velocity.change ?? 0;
  const rising = change > 0;
  const falling = change < 0;
  const volatile = velocity.trend === 'volatile';
  const converging = dispersion?.status === 'ok' && dispersion.direction === 'converging';
  const confFalling = confidenceTrend === 'falling';
  const confHigh = currentConfidence === 'high';
  const jump = velocity.jump;

  if (!isProb) {
    // value kinds (survival/bucket/touch)
    if (rising && confFalling) return 'The median is rising but confidence is falling, suggesting growing uncertainty about a higher valuation.';
    if (converging && volatile) return 'The IQR is narrowing but price drift is volatile — the market is tightening around an unstable centre.';
    if (rising && converging && confHigh)
      return 'Rising median, narrowing uncertainty band, and high confidence signal a market converging on a higher valuation.';
  } else if (falling && (volatile || (jump && jump.hasRecentJump))) {
    // prob kinds (binary/categorical)
    return 'Probability is falling and momentum is accelerating — the market is increasingly pricing out this outcome.';
  }
  if (jump && jump.hasRecentJump) return `The market moved sharply on ${jump.jumpDate} — the current reading reflects post-jump consensus, not gradual drift.`;
  return null;
}

/**
 * v1 ITEM 1 — BINARY narrative: the YES probability, its 30d/7d move (when history exists), the
 * consensus read, and confidence — one deterministic paragraph. Δ sentences OMIT (never "—") with
 * no history. `prob` in 0..1; `change30`/`change7` are probability deltas (0..1) or null.
 *
 * @param {object} o
 * @param {number|null|undefined} o.prob
 * @param {number|null} [o.change30]
 * @param {number|null} [o.change7]
 * @param {string|null} [o.reliabilityTier]
 * @param {string|null} [o.liquidityTier]
 * @param {string|null} [o.resolvedLabel] when set, returns the resolved-aware variant (RESOLVED
 *   binary; e.g. "resolved YES") and skips the live consensus/confidence clauses.
 * @returns {string}
 */
export function binaryNarrative({ prob, change30 = null, change7 = null, reliabilityTier = null, liquidityTier = null, resolvedLabel = null }) {
  if (resolvedLabel) {
    let s = `This market has resolved — ${resolvedLabel}.`;
    if (change30 != null && Number.isFinite(change30)) {
      s += ` It moved ${change30 < 0 ? 'down' : 'up'} ${ppMag(change30)} over its final month.`;
    }
    return s;
  }
  if (prob == null || !Number.isFinite(prob)) return '';
  const parts = [];
  let s1 = `The market implies a ${Math.round(prob * 100)}% chance of YES`;
  const moves = [];
  if (change30 != null && Number.isFinite(change30)) moves.push(`${change30 < 0 ? 'down' : 'up'} ${ppMag(change30)} over the past month`);
  if (change7 != null && Number.isFinite(change7)) moves.push(`${change7 < 0 ? 'down' : 'up'} ${ppMag(change7)} this week`);
  if (moves.length) s1 += `, ${moves.join(' and ')}`;
  parts.push(`${s1}.`);
  const read =
    prob >= 0.8
      ? 'a strong YES consensus'
      : prob <= 0.2
        ? 'a strong NO consensus'
        : prob >= 0.6 || prob <= 0.4
          ? 'a directional lean'
          : 'a contested book with no clear side';
  parts.push(`The price reflects ${read}.`);
  const conf = confidenceSentence(reliabilityTier, liquidityTier);
  if (conf) parts.push(conf);
  return parts.join(' ');
}

/**
 * v1 ITEM 1 — TOUCH narrative: the implied trading range, the midpoint's move over 30d/7d (when
 * history exists), and confidence. There is no median for a touch market, so the headline is the
 * range; `midChange30`/`midChange7` are midpoint deltas in `unit` (value space) or null.
 *
 * @param {object} o
 * Increment 7: the framing sentence is now explicit BARRIER-OPTION language — a touch leg prices
 * P(price touches a level before expiry), which is categorically NOT a settlement forecast; a fund
 * reading the range as a settlement band makes a category error. `resolves` is the expiry date.
 *
 * @param {object} o
 * @param {string} o.lowLabel
 * @param {string} o.highLabel
 * @param {number|null} [o.midChange30]
 * @param {number|null} [o.midChange7]
 * @param {string} [o.unit]
 * @param {string|null} [o.reliabilityTier]
 * @param {string|null} [o.liquidityTier]
 * @param {string|null} [o.resolves]
 * @param {string|null} [o.resolvedLabel] when set, returns the resolved-aware variant — a fixed
 *   "has resolved" sentence plus the barrier-option framing, no tradability clause and no implied-
 *   range-runs sentence (there is no live range to report once settled).
 * @returns {string}
 */
export function touchNarrative({
  lowLabel,
  highLabel,
  midChange30 = null,
  midChange7 = null,
  unit = '',
  reliabilityTier = null,
  liquidityTier = null,
  resolves = null,
  resolvedLabel = null,
}) {
  if (resolvedLabel) {
    return `This market has resolved — ${resolvedLabel}. This was a barrier-option market: each leg priced the probability of touching a level before expiry, not a settlement value.`;
  }
  if (!lowLabel || !highLabel) return '';
  const parts = [];
  let s1 = `The implied barrier range runs ${lowLabel} to ${highLabel}`;
  const moves = [];
  const fmt = (c) => `$${Math.abs(c).toFixed(2)}${unit}`;
  if (midChange30 != null && Number.isFinite(midChange30))
    moves.push(`the midpoint ${midChange30 < 0 ? 'down' : 'up'} ${fmt(midChange30)} over the past month`);
  if (midChange7 != null && Number.isFinite(midChange7)) moves.push(`${midChange7 < 0 ? 'down' : 'up'} ${fmt(midChange7)} this week`);
  if (moves.length) s1 += `, with ${moves.join(' and ')}`;
  parts.push(`${s1}.`);
  const before = resolves ? `before ${resolves}` : 'before expiry';
  parts.push(
    `This is a barrier-option market: each leg prices P(price touches a level ${before}). The implied range ${lowLabel}–${highLabel} is where 50% of the market's barrier probability mass sits — not a settlement forecast.`,
  );
  const conf = confidenceSentence(reliabilityTier, liquidityTier);
  if (conf) parts.push(conf);
  return parts.join(' ');
}

/**
 * v1 ITEM 1 — CATEGORICAL narrative: the leading outcome and its probability, its 30d/7d move, the
 * consensus read (from normalized entropy), and confidence. `change30`/`change7` are dominant-prob
 * deltas (0..1) or null; `noConsensus` true when no outcome clears 50%.
 *
 * @param {object} o
 * @param {string|null} o.dominantOutcome
 * @param {number|null} o.dominantProb
 * @param {number|null} [o.change30]
 * @param {number|null} [o.change7]
 * @param {number|null} [o.entropy]
 * @param {string|null} [o.reliabilityTier]
 * @param {string|null} [o.liquidityTier]
 * @param {boolean} [o.noConsensus]
 * @param {string|null} [o.resolvedLabel] when set, returns the resolved-aware variant (the winning
 *   outcome) plus the final-month move sentence when change30 is present; skips the live clauses.
 * @returns {string}
 */
export function categoricalNarrative({
  dominantOutcome,
  dominantProb,
  change30 = null,
  change7 = null,
  entropy = null,
  reliabilityTier = null,
  liquidityTier = null,
  noConsensus = false,
  resolvedLabel = null,
}) {
  if (resolvedLabel) {
    let s = `This market has resolved — ${resolvedLabel}.`;
    if (change30 != null && Number.isFinite(change30)) {
      s += ` It moved ${change30 < 0 ? 'down' : 'up'} ${ppMag(change30)} over its final month.`;
    }
    return s;
  }
  if (!dominantOutcome || dominantProb == null) return '';
  const parts = [];
  let s1 = noConsensus
    ? `No single outcome clears 50%; the leader is ${dominantOutcome} at ${Math.round(dominantProb * 100)}%`
    : `The market's most likely outcome is ${dominantOutcome} at ${Math.round(dominantProb * 100)}%`;
  const moves = [];
  if (change30 != null && Number.isFinite(change30)) moves.push(`${change30 < 0 ? 'down' : 'up'} ${ppMag(change30)} over the past month`);
  if (change7 != null && Number.isFinite(change7)) moves.push(`${change7 < 0 ? 'down' : 'up'} ${ppMag(change7)} this week`);
  if (moves.length) s1 += `, ${moves.join(' and ')}`;
  parts.push(`${s1}.`);
  if (entropy != null && Number.isFinite(entropy)) {
    const read = entropy < 0.5 ? 'The field shows high consensus.' : entropy < 0.78 ? 'The field is contested.' : 'The field is wide open.';
    parts.push(read);
  }
  const conf = confidenceSentence(reliabilityTier, liquidityTier);
  if (conf) parts.push(conf);
  return parts.join(' ');
}
