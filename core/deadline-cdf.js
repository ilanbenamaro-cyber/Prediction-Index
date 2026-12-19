// core/deadline-cdf.js — build the canonical record for a proven DEADLINE LADDER ("X by date1..daten").
//
// Peer to categorical.js: same record envelope, confidence, freshness, liquidity and raw_inputs/hash handling
// (D2: raw_inputs and raw_sha256 come from `live` untouched); only `derived` differs. The curve math lives in
// timing/curve.js and the leg dates in timing/legs.js; this file only assembles and words the record.
//
//   live: fetchCategoricalSnapshot shape; each outcomes[] entry also carries market_id (gamma id) and
//         settled ('yes' | 'no' | null); live.leg_labels (optional) maps a proof leg's market id → its label, so a
//         proven leg with no witnessed price is still shown ("no price") rather than dropped.
//   proof: the Proof from timing/proof.js — curve_legs say which outcomes are on the curve.

import { buildFreshness } from './freshness.js';
import { SCHEMA_VERSION } from './snapshot.js';
import { daysUntil } from './confidence.js';
import { scoreCategoricalConfidence } from './categorical.js';
import { legDeadline, deadlineFromIso } from './timing/legs.js';
import { buildTiming } from './timing/curve.js';
import { fmtDay } from './timing/day.js';

const num = (v) => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

/** Deterministic one-liner — only claims backed by the computed curve. */
function buildTimingNarrative(timing) {
  if (timing.happened) return `Happened by ${fmtDay(timing.happened.by)}.`;
  const w = timing.windows;
  if (!w || !timing.median) return 'Fewer than two legs carry a price, so no timing curve is shown.';
  if (timing.median.beyond_last) return `Markets price less than 50% by ${fmtDay(w[w.length - 1].from)}.`;
  const { from, to } = w[timing.median.window_index];
  return from == null ? `Markets put the median before ${fmtDay(to)}.` : `Markets put the median between ${fmtDay(from)} and ${fmtDay(to)}.`;
}

export function buildDeadlineCdfRecord(live, methodologyVersion, config, lifecycle = null, proof, freshnessThresholdHours = undefined, freshnessSchedule = undefined) {
  if (!config) throw new Error('buildDeadlineCdfRecord: a MarketConfig is required');
  if (!proof) throw new Error('buildDeadlineCdfRecord: a Proof is required');

  const byId = new Map((live.outcomes ?? []).filter((o) => o.market_id != null).map((o) => [String(o.market_id), o]));
  const notComparable = [];
  const curveLegs = [];
  for (const { id, deadline: storedIso } of proof.curve_legs) {
    const o = byId.get(String(id));
    if (!o) {
      // proven but no witnessed price: shown as "no price" on the stored deadline (never priced, never in raw_inputs)
      const deadline = deadlineFromIso(storedIso);
      if (!deadline) continue;
      curveLegs.push({
        id: String(id), label: live.leg_labels?.[String(id)] ?? storedIso, deadline,
        raw: null, bid: null, ask: null, volume: null, midpoint_source: null, settled: null,
      });
      continue;
    }
    const deadline = legDeadline(o.question, o.leg_end_date);
    if (deadline.excluded) { notComparable.push({ id: String(id), label: o.label, reason: deadline.excluded }); continue; }
    curveLegs.push({
      id: String(id), label: o.label, deadline,
      raw: Number.isFinite(o.prob) ? o.prob : null,
      bid: num(o.best_bid), ask: num(o.best_ask),
      volume: o.volume ?? null, midpoint_source: o.midpoint_source ?? null, settled: o.settled ?? null,
    });
  }
  for (const nc of proof.not_comparable ?? []) {
    const o = byId.get(String(nc.id));
    if (o) notComparable.push({ id: String(nc.id), label: o.label, reason: nc.reason });
  }

  const timing = buildTiming(curveLegs, Date.parse(live.fetched_at));
  const legsPriced = curveLegs.filter((l) => l.settled === 'no' || l.raw != null).length;
  const legs = timing.legs.map((l) => ({
    id: l.id, label: l.label, deadline: l.deadline.iso,
    raw_probability: l.raw, ...(l.adjusted_probability != null ? { adjusted_probability: l.adjusted_probability } : {}),
    volume: l.volume, midpoint_source: l.midpoint_source, ...(l.settled ? { settled: l.settled } : {}),
    ...(l.bound_only ? { bound_only: l.bound_only } : {}), // R8: one-sided quote (omit-when-absent)
    // 1.21.0: the leg's raw quote (omit-when-absent), so the page can bound each window's hazard display-side
    ...(l.bid != null ? { bid: l.bid } : {}), ...(l.ask != null ? { ask: l.ask } : {}),
  }));

  const confidence = scoreCategoricalConfidence({
    rawInputs: live.raw_inputs, totalVolume: live.total_volume,
    midpointFallback: live.midpoint_fallback ?? null, lifecycle,
    windowedVolume: live.liquidity ?? null,
    daysToExpiry: daysUntil(config.resolves, live.fetched_at),
    entropy: null, dominantProb: null, // no PMF here: the consensus lift must not fire
  });

  /** @type {Record<string, any>} open-ended derived block (schema-validated); optional fields added below */
  const derived = {
    kind: 'deadline_cdf',
    legs,
    ...(timing.windows ? { windows: timing.windows } : {}),
    ...(timing.median ? { median: timing.median } : {}),
    ...(timing.band ? { band: timing.band } : {}),
    ...(timing.order_breaks ? { order_breaks: timing.order_breaks } : {}),
    ...(timing.happened ? { happened: timing.happened } : {}),
    ...(notComparable.length ? { not_comparable: notComparable } : {}),
    // The sticky proof read back by the next compute (lib/compute.mjs priorProofOf). not_comparable is NOT stored
    // here: reproveLadder recomputes it, and derived.not_comparable is its one (labelled) copy.
    timing: { basis: {
      rules_form: proof.rules_form, proven_at: proof.proven_at, curve_legs: proof.curve_legs,
      legs_priced: legsPriced, legs_total: curveLegs.length,
    } },
    total_volume: live.total_volume ?? 0,
    confidence,
    narrative: buildTimingNarrative(timing),
    freshness: buildFreshness(live.fetched_at, null, freshnessThresholdHours, lifecycle, freshnessSchedule),
  };
  if (live.liquidity) derived.liquidity = live.liquidity;

  const snapshot = {
    snapshot_id: live.fetched_at,
    fetched_at: live.fetched_at,
    source: { provider: 'Polymarket', endpoints: live.endpoints, raw_sha256: live.raw_sha256 },
    raw_inputs: live.raw_inputs,
    derived,
  };
  if (lifecycle) snapshot.lifecycle = lifecycle;

  return {
    schema_version: SCHEMA_VERSION,
    methodology_version: methodologyVersion,
    assumptions_version: null,
    asset: { id: config.id, name: config.name, platform: config.platform, market_url: config.market_url, resolves: config.resolves },
    snapshot,
  };
}
