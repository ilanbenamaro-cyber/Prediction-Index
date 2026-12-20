// core/bucket-guard.js — the bucket-PMF mass guard (methodology 1.18.0). Pure, no I/O.
//
// A bucket board's de-vig normalizes the bucket prices to sum to 1 whatever they sum to. When the raw mass is far
// from 1 (tick-floor buckets beside a 99% "No IPO" leg; overlapping "X% or more" legs) the normalized PMF is a
// fabricated distribution. The guard applies the D13 band before any normalization:
//   - no excluded leg: raw bucket mass outside [0.8, 1.25] → raw prices only (verdict 'mass_out_of_band');
//   - with excluded legs ("not X", "any other outcome"): the band applies to bucket + excluded mass; inside it the
//     PMF is conditional on X, P(X) = 1 − Σ excluded raw prices: below CONDITION_FLOOR the distribution is
//     suppressed ('condition_below_floor'), else it is shown labelled conditional ('conditional').
// Bucket legs at the minimum tick (≤ 0.1¢) or priced from one side of the book carry no shape weight; a board with
// no weighted bucket left is raw prices only ('shape_uninformative').
import { EXCLUSIVE_SUM_MIN, EXCLUSIVE_SUM_MAX } from './bands.js';

export const CONDITION_FLOOR = 0.05;
export const MIN_TICK = 0.001;

const inBand = (x) => x >= EXCLUSIVE_SUM_MIN && x <= EXCLUSIVE_SUM_MAX;
const r4 = (x) => Number(x.toFixed(4));
const sum = (xs) => xs.reduce((a, x) => a + (Number.isFinite(x) ? x : 0), 0);

/** Why a priced bucket leg carries no shape weight: 'min_tick' | 'one_sided' | null. */
export function weightlessReason({ prob, source }) {
  if (Number.isFinite(prob) && prob <= MIN_TICK) return 'min_tick';
  if (source === 'best_bid' || source === 'best_ask') return 'one_sided';
  return null;
}

/**
 * buckets: [{ prob, source }] priced bucket legs (raw YES prices); excluded: [{ label, prob, source }] priced legs
 * that are not buckets. Returns null for an ordinary board (no excluded leg, mass in band), else
 * { verdict, raw_only, reason?, bucket_mass, total_mass?, condition? }.
 * @returns {{ verdict: string, raw_only: boolean, reason?: string, bucket_mass: number, total_mass?: number,
 *   condition?: { probability: number, excluded: object[] } } | null}
 */
export function assessBucketMass(buckets, excluded = []) {
  const bucketMass = sum((buckets ?? []).map((b) => b.prob));
  const ex = (excluded ?? []).filter((e) => Number.isFinite(e.prob));
  if (ex.length === 0) {
    if (inBand(bucketMass)) return null;
    return { verdict: 'mass_out_of_band', raw_only: true, reason: 'bucket_mass_out_of_band', bucket_mass: r4(bucketMass) };
  }
  const exMass = sum(ex.map((e) => e.prob));
  const total = bucketMass + exMass;
  const condition = {
    probability: r4(Math.min(1, Math.max(0, 1 - exMass))),
    excluded: ex.map((e) => ({ label: e.label, raw_probability: e.prob, ...(e.source ? { midpoint_source: e.source } : {}) })),
  };
  const base = { bucket_mass: r4(bucketMass), total_mass: r4(total), condition };
  if (!inBand(total)) return { verdict: 'mass_out_of_band', raw_only: true, reason: 'bucket_mass_out_of_band', ...base };
  if (condition.probability < CONDITION_FLOOR) {
    return { verdict: 'condition_below_floor', raw_only: true, reason: 'bucket_condition_below_floor', ...base };
  }
  return { verdict: 'conditional', raw_only: false, ...base };
}

const pctText = (p) => `${(p * 100).toFixed(p < 0.1 ? 2 : 1)}%`;
const notText = (condition) => condition.excluded.map((e) => `"${e.label}"`).join(' or ');

/** The condition in words: 'not "No IPO by December 31, 2026"'. */
export function conditionText(condition) {
  return `not ${notText(condition)}`;
}

/** Narrative for a raw-only bucket record (no PMF language). */
export function guardNarrative(guard, confidence) {
  const tail = `Reliability is ${confidence?.reliability?.tier ?? 'low'}; liquidity is ${confidence?.liquidity?.tier ?? 'low'}.`;
  if (guard.verdict === 'condition_below_floor') {
    return (
      `The market prices everything except ${notText(guard.condition)} at ${pctText(guard.condition.probability)}; no distribution to show. ` +
      `Each bucket is listed at its raw market price. ${tail}`
    );
  }
  if (guard.verdict === 'shape_uninformative') {
    return (
      'Every bucket is priced at the minimum tick or from one side of the book only, so the prices carry no shape; no distribution to show. ' +
      `Each bucket is listed at its raw market price. ${tail}`
    );
  }
  const m = guard.total_mass ?? guard.bucket_mass;
  return (
    `The bucket prices sum to ${pctText(m)}, outside the 80–125% a single-outcome board needs, so no distribution to show. ` +
    `Each bucket is listed at its raw market price. ${tail}`
  );
}

/**
 * Apply a raw-only guard to a built bucket record IN PLACE: every derivation of the normalized PMF is removed
 * (markets, analytics, adjustment) or nulled (median, mean, IQR), the raw bucket prices are kept in buckets_raw,
 * reliability is LOW with the guard's reason. Returns the record.
 */
export function applyRawOnly(record, guard, bucketsRaw) {
  const d = record.snapshot.derived;
  delete d.markets;
  delete d.market;
  delete d.adjustment;
  delete d.near_settlement;
  d.implied_median = null;
  d.implied_mean = null;
  d.iqr = { p25: null, p75: null };
  d.median = { central: null, low: null, high: null };
  d.mean = { central: null, low: null, high: null };
  d.buckets_raw = bucketsRaw;
  d.bucket_guard = guard;
  d.confidence = { ...d.confidence, reliability: { tier: 'low', score: 0, reasons: [guard.reason] } };
  d.narrative = guardNarrative(guard, d.confidence);
  delete d.narrative_components;
  return record;
}
