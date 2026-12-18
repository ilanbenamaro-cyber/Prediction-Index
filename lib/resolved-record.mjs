// lib/resolved-record.mjs — the minimal RESOLVED-record construction and the resolved-transition router, split out
// of lib/compute.mjs (PR 3.6: no source file over 600 lines; moved verbatim). Same rules as compute: orchestrates
// core/ only, computes no metric, never returns an unvalidated record. Also the per-kind default configs both use.

import METHODOLOGY from '../core/methodology.json' with { type: 'json' };

// core/'s fetchers get their bytes from the shared ingest HTTP client (D3: no network I/O in core/).
import './ingest/core-transport.mjs';

import { countClosed, settledSide, hashRawInputs } from '../core/fetch.js';
import { buildDeadlineCdfRecord } from '../core/deadline-cdf.js';
import { buildTouchRecord } from '../core/touch-record.js';
import { impliedRange } from '../core/touch.js';
import { buildCategoricalRecord } from '../core/categorical.js';
import { buildPmfLadder } from '../core/bucket.js';

import { defaultConfigForLadder } from '../core/market-config.js';
import { parseGammaArr, num, settledYesNum } from '../core/settlement.js';
import { classifyLifecycle } from '../core/lifecycle.js';
import { buildSnapshotRecord, attachAnalytics, attachNarrative, assertSurvivalLadder, applyTailMassRule } from '../core/snapshot.js';
import { buildBinaryRecord } from '../core/binary.js';
import { validateRecord } from '../core/validate.js';

import { HOSTED_VERCEL } from './freshness-schedule.mjs';
import { coverRegistry } from '../core/shapes/index.js';

export function defaultBinaryConfig(id, title = null, endDate = null) {
  return {
    id,
    event_slug: id,
    name: title || id,
    kind: 'binary',
    platform: 'prediction index',
    market_url: `https://polymarket.com/event/${id}`,
    resolves: endDate ? endDate.slice(0, 10) : null,
  };
}

export function defaultTouchConfig(id, title = null, endDate = null) {
  return {
    id,
    event_slug: id,
    name: title || id,
    kind: 'directional_touch',
    platform: 'prediction index',
    market_url: `https://polymarket.com/event/${id}`,
    resolves: endDate ? endDate.slice(0, 10) : null,
  };
}

export function defaultCategoricalConfig(id, title = null, endDate = null) {
  return {
    id,
    event_slug: id,
    name: title || id,
    kind: 'categorical',
    platform: 'prediction index',
    market_url: `https://polymarket.com/event/${id}`,
    resolves: endDate ? endDate.slice(0, 10) : null,
  };
}

export function defaultDeadlineCdfConfig(id, title = null, endDate = null) {
  return {
    id,
    event_slug: id,
    name: title || id,
    kind: 'deadline_cdf',
    platform: 'prediction index',
    market_url: `https://polymarket.com/event/${id}`,
    resolves: endDate ? endDate.slice(0, 10) : null,
  };
}

// ── minimal resolved-record construction (RESOLVED + no cached prior) ──────────────────────────
// Browsing a RESOLVED market the product never captured while OPEN used to 409 ("no prior record
// to freeze") for every shape. Gamma DOES still serve resolved markets (closed:true +
// umaResolutionStatus:"resolved" + settled outcomePrices), so instead of 409ing we build a valid
// record from those SETTLED prices — real, observed data, not an estimate. The design, extended
// here from the binary-only fix to all 5 shapes: construct a `live`-shaped object (the same shape
// each shape's own fetchXSnapshot produces) from the settled outcomePrices, then feed it through
// the SAME builder (buildBinaryRecord/buildSnapshotRecord/buildTouchRecord/buildCategoricalRecord)
// the OPEN path already uses — mirroring the backfill pattern (lib/backfill-record.mjs builds a
// `live`-shaped object from CLOB price HISTORY, not live quotes, and feeds it through the same core
// builders). This reuses every existing formula (isotonic adjustment, quantile crossings, de-vig,
// entropy) instead of re-deriving bucket/CDF math by hand — "one source of truth" (decisions.md).

// parseGammaArr / num / settledYesStr / settledYesNum now live in core/settlement.js —
// hoisted (INC settled-leg-pricing) so the live pricing chain (core/fetch.js priceLeg)
// and these resolved-no-prior builders read settled truth through ONE definition.

/** The winning-outcome label(s) from a RESOLVED lifecycle's resolved_outcome, or 'settled'. Reads
 *  fine for a SHORT resolved_outcome (binary's single rung); the ladder shapes use their own
 *  `ladderSettlementLabel` instead (joining every one of a dozen+ rungs here would be unreadable). */
function resolvedOutcomeLabel(lifecycle) {
  const ro = lifecycle?.resolved_outcome;
  if (!Array.isArray(ro) || ro.length === 0) return 'settled';
  const labels = ro.map((r) => r.outcome).filter(Boolean);
  return labels.length ? labels.join(', ') : 'settled';
}

/** A settlement-zone label for a LADDER (survival/bucket_pmf) shape's resolved_outcome — the same
 *  lastYes/firstNo heuristic the detail view (MarketDetailView.resolvedBand) already uses for a
 *  clean single-direction ladder. NOTE: some gamma events classify as 'survival' via the generic
 *  $-threshold regex while actually being a two-sided "reach $X / dip to $X" structure (a
 *  pre-existing shape-classifier limitation — see the fineKind gotcha entry for the sibling case in
 *  market-history.mjs) — for THOSE the settled per-rung outcomes are genuinely non-monotonic, so
 *  this label may span a wide or unintuitive range. That's a classifier limitation, not something
 *  this function can (or should) paper over by inventing a narrower "cleaner" range. */
function ladderSettlementLabel(lifecycle, prefix = '$', suffix = '') {
  const ro = lifecycle?.resolved_outcome;
  if (!Array.isArray(ro) || ro.length === 0) return 'settled';
  const yesT = ro.filter((r) => r.outcome === 'Yes').map((r) => r.threshold);
  const noT = ro.filter((r) => r.outcome === 'No').map((r) => r.threshold);
  const lastYes = yesT.length ? Math.max(...yesT) : null;
  const firstNo = noT.length ? Math.min(...noT) : null;
  if (lastYes != null && firstNo != null) {
    // A CLEAN one-directional ladder always has lastYes < firstNo (Yes at the low thresholds, No at
    // the high ones — SpaceX-style "above $X"). lastYes >= firstNo means the settled outcomes are NOT
    // a simple survival step — the event is a two-sided structure the shape classifier missed (see
    // the caveat on this function above). Asserting a specific "$X–$Y" range there would read
    // backwards/confusing and be a plausible-but-WRONG claim, so fall back to an honest non-specific
    // statement instead of inventing a misleading range.
    if (lastYes < firstNo) return `settled in ${prefix}${lastYes}${suffix}–${prefix}${firstNo}${suffix}`;
    return 'settled (see per-threshold outcomes for the exact settlement pattern)';
  }
  if (lastYes != null) return `settled above ${prefix}${lastYes}${suffix}`;
  if (firstNo != null) return `settled below ${prefix}${firstNo}${suffix}`;
  return 'settled';
}

/** A settlement label for a TOUCH shape: which HIGH/LOW level(s) actually touched (settled prob
 *  ≥ 0.5), or 'neither level was touched' when none did. */
function touchSettlementLabel(high, low, unit = '') {
  const pfx = unit === '%' ? '' : '$'; // percent levels carry no '$' prefix (lib/market-history.mjs deriveTouchSeries)
  const hit = [
    ...high.filter((p) => p.prob >= 0.5).map((p) => `HIGH ${pfx}${p.level}${unit}`),
    ...low.filter((p) => p.prob >= 0.5).map((p) => `LOW ${pfx}${p.level}${unit}`),
  ];
  return hit.length ? `touched ${hit.join(', ')}` : 'neither level was touched';
}

/** Confidence for ANY minimal resolved record: settled-honest, VALID enum tiers (never the literal
 *  'RESOLVED' — the schema locks tier to high|medium|low; see gotchas.md). Reliability HIGH (the
 *  outcome is final, not an estimate); liquidity LOW (you can no longer transact). Set explicitly
 *  rather than via each shape's live scorer, which would report a misleading "tight spread"/"deep
 *  book" default on a market that has no live book at all. Shared across all 5 shapes. */
function resolvedConfidence() {
  return {
    reliability: { tier: 'high', score: 1, reasons: ['market resolved — outcome is final'] },
    liquidity: { tier: 'low', score: 0, reasons: ['market resolved — no longer trading'] },
  };
}

/** The per-leg lifecycle status rows every shape's minimal builder needs to classify (or receive)
 *  the RESOLVED lifecycle, from a legs-with-{closed,active,accepting_orders,outcomes,outcome_prices}
 *  array. Mirrors each fetchXStatus function's own mapping (indexed by position, not threshold). */
export function statusFromLegs(legs) {
  return legs.map((l, i) => ({
    threshold: i,
    closed: l.closed,
    active: l.active,
    accepting_orders: l.accepting_orders,
    umaResolutionStatus: l.uma_resolution_status,
    outcomes: l.outcomes,
    outcomePrices: l.outcome_prices,
  }));
}

/** A clean 409 for the rare case where NO leg of a resolved market has a parseable settled price —
 *  the schema requires real markets/series data for the ladder/touch shapes, so there is genuinely
 *  nothing valid to build (never fabricate a threshold/probability that was never observed). */
function noParseableSettlementError(id) {
  const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is RESOLVED with no parseable settled prices — cannot build a record`));
  e.code = 409;
  return e;
}

/**
 * Build a MINIMAL but fully-VALID frozen record for a RESOLVED market of any shape that was NEVER
 * cached (no prior to freeze). Dispatches to a per-shape builder; each constructs a `live`-shaped
 * object from the settled outcomePrices and feeds it through the SAME builder the OPEN path uses.
 * Never throws for a malformed-but-partially-parseable gamma shape (per-leg null-safe fallbacks);
 * DOES throw a clean 409 when a shape's schema branch requires real data we genuinely don't have
 * (see `noParseableSettlementError`) — that is the honest failure, not a bug.
 *
 * @param {'binary'|'survival'|'bucket_pmf'|'directional_touch'|'categorical'|'deadline_cdf'} shape
 * @param {object} meta shape-specific gamma meta: fetchBinaryMeta (binary) / fetchMarketMeta legs
 *                 array (survival) / fetchBucketMeta (bucket_pmf) / fetchTouchMeta (directional_touch)
 *                 / fetchCategoricalMeta (categorical) / deadlineCdfMetaFromEvent (deadline_cdf) result
 * @param {string} id the event slug
 * @param {object|null} [lifecycle] a precomputed RESOLVED lifecycle; recomputed from `meta` when omitted
 * @returns {{ record: object, lifecycle: object, config: object }}
 */
export function buildMinimalResolvedRecord(shape, meta, id, lifecycle = null) {
  const build = Object.hasOwn(MINIMAL_BY_SHAPE, shape) ? MINIMAL_BY_SHAPE[shape] : null;
  if (build) return build(meta, id, lifecycle);
  // An unrecognized shape (or 'unsupported', which has no record): nothing we can build safely — never fabricate a record for a schema
  // branch we don't understand.
  const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is RESOLVED with no prior record and an unrecognized shape "${shape}"`));
  e.code = 409;
  throw e;
}

/** The minimal resolved builder per registry kind (every kind but the 'unsupported' verdict). Function declarations
 *  below are hoisted, so the table can name them here. */
const MINIMAL_BY_SHAPE = coverRegistry(
  'buildMinimalResolvedRecord',
  {
    deadline_cdf: buildMinimalDeadlineCdf,
    binary: buildMinimalBinary,
    directional_touch: buildMinimalTouch,
    bucket_pmf: buildMinimalBucketPmf,
    survival: buildMinimalSurvival,
    categorical: buildMinimalCategorical,
  },
  { except: ['unsupported'] },
);

/**
 * The RESOLVED-lifecycle transition, shared by all 5 shapes (fix/resolved-transition-settled-truth).
 *
 * Before this fix, a market resolving out from under a cached prior called freezePriorRecord, which
 * keeps the prior's `fetched_at` — and writeRecord upserts on (market_id, fetched_at) with
 * ignoreDuplicates, so the RESOLVED row silently never landed: the market stayed OPEN in the cache
 * forever and every serve repeated probe→freeze→no-op (live victims: world-cup-winner,
 * which-continent-will-win-the-world-cup). The fix: a RESOLVED transition ALWAYS tries to build
 * SETTLED TRUTH via buildMinimalResolvedRecord (the same builder the no-prior "browse a resolved
 * market for the first time" path already uses) — this naturally gets a NEW fetched_at (`now`), so
 * the write is a genuine insert, not a same-key upsert. Only when NO leg has a parseable settled
 * price (buildMinimalResolvedRecord's typed 409) do we DEGRADE to the old freeze behavior — logged
 * LOUD (never a silent fallback) — and that freeze must declare writeReplace:true, because it keeps
 * the prior's fetched_at and would otherwise silently no-op for the exact reason this fix exists.
 * A prior-less RESOLVED (first-ever browse) still 409s on unparseable settlement — there is nothing
 * to degrade TO.
 *
 * @param {'binary'|'survival'|'bucket_pmf'|'directional_touch'|'categorical'|'deadline_cdf'} shape
 * @param {object} meta shape-specific gamma meta (same as buildMinimalResolvedRecord)
 * @param {string} id the event slug
 * @param {object} lifecycle the RESOLVED lifecycle
 * @param {object|null} prior the last cached record, or null
 * @param {() => {record:object, lifecycle:object, config:object}} degradeFn builds the per-shape freeze
 * @returns {{record:object, lifecycle:object, config:object, writeReplace:boolean}}
 */
export function resolveTransition(shape, meta, id, lifecycle, prior, degradeFn) {
  try {
    return { ...buildMinimalResolvedRecord(shape, meta, id, lifecycle), writeReplace: false };
  } catch (err) {
    if (!prior || err.code !== 409) throw err; // no prior to degrade to, or an unexpected failure
    console.warn('[resolved-transition] DEGRADED to freeze', JSON.stringify({ id, error: err.message }));
    return { ...degradeFn(), writeReplace: true };
  }
}

/** BINARY: a valid kind:'binary' record from the settled YES/NO prices (unchanged behavior from
 *  the original binary-only fix — see [[decisions]] "Resolved markets with NO prior…"). */
function buildMinimalBinary(meta, id, lifecycle) {
  const asOf = new Date().toISOString();
  const lc =
    lifecycle ??
    classifyLifecycle(
      statusFromLegs([
        {
          closed: meta.closed,
          active: meta.active,
          accepting_orders: meta.accepting_orders,
          uma_resolution_status: meta.uma_resolution_status,
          outcomes: meta.outcomes,
          outcome_prices: meta.outcome_prices,
        },
      ]),
      asOf,
    );

  // Align YES/NO to their outcome labels; fall back to positional [0]=YES, [1]=NO.
  const outcomes = parseGammaArr(meta.outcomes) ?? [];
  const prices = parseGammaArr(meta.outcome_prices) ?? [];
  const idxYes = outcomes.findIndex((o) => String(o).toLowerCase() === 'yes');
  const idxNo = outcomes.findIndex((o) => String(o).toLowerCase() === 'no');
  const priceStr = (i, posFallback) => (i >= 0 && prices[i] != null ? String(prices[i]) : prices[posFallback] != null ? String(prices[posFallback]) : null);
  const yesStr = priceStr(idxYes, 0);
  const noStr = priceStr(idxNo, 1);

  // raw_inputs over the SETTLED prices (threshold 1 = YES, 0 = NO — the same synthetic-key trick the
  // live binary fetcher uses), hashed by canonicalizeRawInputs UNCHANGED. `midpoint_source` is NOT in
  // the canonicalizer, so the frozen hash recipe stays byte-stable.
  const raw_inputs = [
    {
      token_id: meta.yes_token ?? null,
      threshold: 1,
      midpoint: yesStr ?? '0',
      best_bid: null,
      best_ask: null,
      volume: meta.volume ?? null,
      midpoint_source: 'resolved_settlement',
    },
    {
      token_id: meta.no_token ?? null,
      threshold: 0,
      midpoint: noStr ?? '0',
      best_bid: null,
      best_ask: null,
      volume: meta.volume ?? null,
      midpoint_source: 'resolved_settlement',
    },
  ];

  const live = {
    fetched_at: asOf,
    endpoints: [`https://gamma-api.polymarket.com/events?slug=${id}`],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    probability: num(yesStr),
    probability_no: num(noStr),
    total_volume: meta.volume ?? 0,
    yes_best_bid: null,
    yes_best_ask: null,
    midpoint_fallback: null,
    liquidity: null,
    title: meta.title,
    end_date: meta.end_date,
  };
  const config = defaultBinaryConfig(id, meta.title, meta.end_date);
  const record = buildBinaryRecord(live, METHODOLOGY.version, config, lc, undefined, HOSTED_VERCEL);
  record.snapshot.derived.confidence = resolvedConfidence();
  record.snapshot.derived.narrative = `This market resolved ${resolvedOutcomeLabel(lc)}. No further updates.`;

  validateRecord(record);
  return { record, lifecycle: lc, config };
}

/** SURVIVAL (a plain threshold ladder — SpaceX-shaped): a valid ladder record whose markets[] rows
 *  are the settled 0/1 per-threshold outcomes, run through the SAME buildSnapshotRecord + isotonic
 *  adjustment the OPEN path uses. The isotonic step (adjustSnapshot, inside buildDerived) is what
 *  makes this safe even for a genuinely non-monotonic settled ladder (see the comment on
 *  `ladderSettlementLabel` — some 'survival'-classified events are actually two-sided) — it's the
 *  SAME correction mechanism already trusted for noisy LIVE quotes, not new/invented math, and
 *  `adjustment.monotonicity_violations`/`max_adjustment` honestly record how much it had to correct.
 *  @param {Array<object>} legs a fetchMarketMeta result (threshold/label/token_id/volume/…) */
function buildMinimalSurvival(legs, id, lifecycle) {
  const asOf = new Date().toISOString();
  const statusArr = legs.map((m) => ({
    threshold: m.threshold,
    closed: m.closed,
    active: m.active,
    accepting_orders: m.accepting_orders,
    umaResolutionStatus: m.uma_resolution_status,
    outcomes: m.outcomes,
    outcomePrices: m.outcome_prices,
  }));
  const lc = lifecycle ?? classifyLifecycle(statusArr, asOf);

  const raw_inputs = [];
  const marketsIn = [];
  for (const m of legs) {
    const settled = settledYesNum(m.outcomes, m.outcome_prices);
    if (settled == null) continue; // drop an unparseable rung — never fabricate its price
    raw_inputs.push({
      token_id: m.token_id ?? null,
      threshold: m.threshold,
      midpoint: String(settled),
      best_bid: null,
      best_ask: null,
      volume: m.volume ?? null,
      midpoint_source: 'resolved_settlement',
    });
    marketsIn.push({ label: m.label, threshold: m.threshold, prob: settled, volume: m.volume ?? null });
  }
  if (marketsIn.length === 0) throw noParseableSettlementError(id);

  const live = {
    fetched_at: asOf,
    endpoints: [`https://gamma-api.polymarket.com/events?slug=${id}`],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    markets: marketsIn,
  };
  const unit = legs.find((m) => m.unit_suffix != null)?.unit_suffix ?? '';
  const config = defaultConfigForLadder(
    marketsIn.map((m) => m.threshold),
    {
      id,
      event_slug: id,
      name: id,
      unit_prefix: '$',
      unit_suffix: unit,
    },
  );
  config.threshold.parser = 'money'; // generic: the tail-mass rule applies
  const anomalies = { stale: false, closedCount: countClosed(statusArr), liquidityDrop: null };
  const record = buildSnapshotRecord(live, METHODOLOGY.version, anomalies, config, lc, undefined, HOSTED_VERCEL);
  applyTailMassRule(record, config);
  assertSurvivalLadder(record, id); // 1.17.0: repeated thresholds or a negative mean → typed 422
  attachAnalytics(record, { priors: {}, config });
  record.assumptions_version = null; // no Tier-2 scenarios for a minimal resolved record
  attachNarrative(record, { config });

  record.snapshot.derived.confidence = resolvedConfidence();
  record.snapshot.derived.narrative = `This market has resolved — ${ladderSettlementLabel(lc, '$', unit)}. No further updates.`;

  validateRecord(record);
  return { record, lifecycle: lc, config };
}

/** BUCKET_PMF (Bitcoin/Anthropic-style disjoint intervals): settled 0/1 per bucket fed through the
 *  SAME buildPmfLadder the OPEN path uses to derive the survival curve + PMF mean — the "which
 *  bucket won" settlement is a degenerate (single-step) PMF, so no de-vig is needed (exactly one
 *  leg is 1, the rest 0, already summing to 1). Mirrors computeBucketPmfRecord's construction.
 *  @param {object} bucketMeta a fetchBucketMeta result ({title,end_date,unitInfo,legs}) */
function buildMinimalBucketPmf(bucketMeta, id, lifecycle) {
  const asOf = new Date().toISOString();
  const { divisor, unit } = bucketMeta.unitInfo;
  const prefix = unit === '%' ? '' : '$';
  const statusArr = statusFromLegs(bucketMeta.legs);
  const lc = lifecycle ?? classifyLifecycle(statusArr, asOf);

  // Same synthetic-floor trick fetchBucketPmfSnapshot uses for an open-bottom bucket (lo=-Infinity).
  const finiteLos = bucketMeta.legs.map((l) => l.lo).filter(Number.isFinite);
  const minFiniteLo = finiteLos.length ? Math.min(...finiteLos) : 0;
  const finiteWidths = bucketMeta.legs
    .filter((l) => Number.isFinite(l.lo) && Number.isFinite(l.hi))
    .map((l) => l.hi - l.lo)
    .sort((a, b) => a - b);
  const medianWidth = finiteWidths.length ? finiteWidths[Math.floor(finiteWidths.length / 2)] : 1;
  const syntheticFloor = minFiniteLo - medianWidth;
  const loKey = (lo) => (Number.isFinite(lo) ? lo : syntheticFloor) / divisor;

  const raw_inputs = [];
  const pmfLegs = [];
  const volByLo = new Map();
  for (const l of bucketMeta.legs) {
    const settled = settledYesNum(l.outcomes, l.outcome_prices);
    if (settled == null) continue;
    const key = loKey(l.lo);
    raw_inputs.push({
      token_id: l.token_id ?? null,
      threshold: key,
      midpoint: String(settled),
      best_bid: null,
      best_ask: null,
      volume: l.volume ?? null,
      midpoint_source: 'resolved_settlement',
    });
    pmfLegs.push({ lo: key, hi: Number.isFinite(l.hi) ? l.hi / divisor : Infinity, prob: settled });
    volByLo.set(key, l.volume ?? 0);
  }
  if (pmfLegs.length === 0) throw noParseableSettlementError(id);

  const { markets: survival, mean: pmfMean } = buildPmfLadder(pmfLegs);
  const markets = survival.map((m) => ({
    label: `>${prefix}${m.threshold}${unit}`,
    threshold: m.threshold,
    prob: m.prob,
    volume: volByLo.get(m.threshold) ?? 0,
  }));

  const live = {
    fetched_at: asOf,
    endpoints: [`https://gamma-api.polymarket.com/events?slug=${id}`],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    markets,
  };
  const config = defaultConfigForLadder(
    markets.map((m) => m.threshold),
    {
      id,
      event_slug: id,
      name: bucketMeta.title || id,
      platform: 'prediction index',
      market_url: `https://polymarket.com/event/${id}`,
      resolves: bucketMeta.end_date ? bucketMeta.end_date.slice(0, 10) : null,
      unit_prefix: prefix,
      unit_suffix: unit,
    },
  );
  const anomalies = { stale: false, closedCount: countClosed(statusArr), liquidityDrop: null };
  const record = buildSnapshotRecord(live, METHODOLOGY.version, anomalies, config, lc, undefined, HOSTED_VERCEL);
  attachAnalytics(record, { priors: {}, config });
  record.assumptions_version = null;
  attachNarrative(record, { config });

  const d = record.snapshot.derived;
  d.implied_mean = pmfMean;
  d.total_volume = [...volByLo.values()].reduce((s, v) => s + v, 0);
  d.market_shape = 'bucket_pmf';

  record.snapshot.derived.confidence = resolvedConfidence();
  record.snapshot.derived.narrative = `This market has resolved — ${ladderSettlementLabel(lc, prefix, unit)}. No further updates.`;

  validateRecord(record);
  return { record, lifecycle: lc, config };
}

/** DIRECTIONAL_TOUCH: settled 0/1 per HIGH/LOW leg fed through the SAME impliedRange crossing math
 *  the OPEN path uses (finds the settled touch/no-touch boundary), then buildTouchRecord. A touch
 *  record tolerates empty/one-sided series (implied_range null bounds are an already-handled UI
 *  state — "n/a"), so only a TRULY empty leg set is a hard failure.
 *  @param {object} touchMeta a fetchTouchMeta result ({title,end_date,unitInfo,legs}) */
function buildMinimalTouch(touchMeta, id, lifecycle) {
  const asOf = new Date().toISOString();
  const { divisor, unit } = touchMeta.unitInfo;
  const statusArr = statusFromLegs(touchMeta.legs);
  const lc = lifecycle ?? classifyLifecycle(statusArr, asOf);

  const raw_inputs = [];
  const high = [],
    low = [];
  for (const l of touchMeta.legs) {
    const settled = settledYesNum(l.outcomes, l.outcome_prices);
    if (settled == null) continue;
    const lvl = l.level / divisor;
    const signed = (l.side === 'HIGH' ? 1 : -1) * lvl;
    raw_inputs.push({
      token_id: l.token_id ?? null,
      threshold: signed,
      midpoint: String(settled),
      best_bid: null,
      best_ask: null,
      volume: l.volume ?? null,
      midpoint_source: 'resolved_settlement',
    });
    (l.side === 'HIGH' ? high : low).push({ level: lvl, prob: settled, volume: l.volume ?? 0 });
  }
  if (high.length + low.length === 0) throw noParseableSettlementError(id);
  high.sort((a, b) => a.level - b.level);
  low.sort((a, b) => a.level - b.level);

  const live = {
    fetched_at: asOf,
    endpoints: [`https://gamma-api.polymarket.com/events?slug=${id}`],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    high_series: high,
    low_series: low,
    implied_range: impliedRange(high, low),
    unit,
    total_volume: touchMeta.legs.reduce((s, l) => s + (l.volume ?? 0), 0),
    title: touchMeta.title,
    end_date: touchMeta.end_date,
  };
  const config = defaultTouchConfig(id, touchMeta.title, touchMeta.end_date);
  const record = buildTouchRecord(live, METHODOLOGY.version, config, lc, undefined, HOSTED_VERCEL);

  record.snapshot.derived.confidence = resolvedConfidence();
  record.snapshot.derived.narrative = `This market has resolved — ${touchSettlementLabel(high, low, unit)}. No further updates.`;

  validateRecord(record);
  return { record, lifecycle: lc, config };
}

/** CATEGORICAL: settled 0/1 per outcome fed through the SAME buildCategoricalRecord the OPEN path
 *  uses (de-vig is a no-op on an already-degenerate 0/1 distribution). Its `outcomes` field itself
 *  has no minItems (parseCategoricalOutcomes/shannonEntropy degrade gracefully to an empty
 *  distribution), but `raw_inputs` has a SCHEMA-WIDE minItems:1 (every shape's snapshot requires
 *  at least one raw input row) — so an all-unparseable leg set still needs the same honest 409 as
 *  ladder/touch, it just can't be skipped via a degenerate `outcomes` value.
 *  @param {object} catMeta a fetchCategoricalMeta result ({title,end_date,legs}) */
function buildMinimalCategorical(catMeta, id, lifecycle) {
  const asOf = new Date().toISOString();
  const statusArr = statusFromLegs(catMeta.legs);
  const lc = lifecycle ?? classifyLifecycle(statusArr, asOf);

  const raw_inputs = [];
  const outcomes = [];
  catMeta.legs.forEach((l, i) => {
    const settled = settledYesNum(l.outcomes, l.outcome_prices);
    if (settled == null) return; // skip by original index — mirrors fetchCategoricalSnapshot
    raw_inputs.push({
      token_id: l.token_id ?? null,
      threshold: i,
      midpoint: String(settled),
      best_bid: null,
      best_ask: null,
      volume: l.volume ?? null,
      midpoint_source: 'resolved_settlement',
    });
    outcomes.push({ label: l.label, prob: settled, volume: l.volume ?? null, midpoint_source: 'resolved_settlement' });
  });
  if (raw_inputs.length === 0) throw noParseableSettlementError(id);

  const live = {
    fetched_at: asOf,
    endpoints: [`https://gamma-api.polymarket.com/events?slug=${id}`],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    outcomes,
    total_volume: catMeta.legs.reduce((s, l) => s + (l.volume ?? 0), 0),
    title: catMeta.title,
    end_date: catMeta.end_date,
  };
  const config = defaultCategoricalConfig(id, catMeta.title, catMeta.end_date);
  const record = buildCategoricalRecord(live, METHODOLOGY.version, config, lc, undefined, HOSTED_VERCEL);

  const winner = record.snapshot.derived.dominant_outcome;
  record.snapshot.derived.confidence = resolvedConfidence();
  record.snapshot.derived.narrative = `This market has resolved${winner ? ` — winning outcome: ${winner}` : ''}. No further updates.`;

  validateRecord(record);
  return { record, lifecycle: lc, config };
}

/** DEADLINE LADDER: each proof leg's settled 0/1 fed through the SAME buildDeadlineCdfRecord the OPEN path uses.
 *  A leg settled YES makes the record `happened`; no parseable leg → the same honest 409 as categorical.
 *  @param {object} dlMeta a deadlineCdfMetaFromEvent result ({title,end_date,legs,all_legs,proof}) */
function buildMinimalDeadlineCdf(dlMeta, id, lifecycle) {
  const asOf = new Date().toISOString();
  const lc = lifecycle ?? classifyLifecycle(statusFromLegs(dlMeta.all_legs ?? dlMeta.legs), asOf);

  const raw_inputs = [];
  const outcomes = [];
  dlMeta.legs.forEach((l, i) => {
    const settled = settledYesNum(l.outcomes, l.outcome_prices);
    if (settled == null) return; // skip by original index — mirrors the live snapshot
    raw_inputs.push({
      token_id: l.token_id ?? null,
      threshold: i,
      midpoint: String(settled),
      best_bid: null,
      best_ask: null,
      volume: l.volume ?? null,
      midpoint_source: 'resolved_settlement',
    });
    outcomes.push({
      label: l.label,
      prob: settled,
      volume: l.volume ?? null,
      midpoint_source: 'resolved_settlement',
      best_bid: null,
      best_ask: null,
      question: l.question ?? null,
      leg_end_date: l.leg_end_date ?? null,
      market_id: l.market_id,
      settled: settledSide('resolved_settlement', settled),
    });
  });
  if (raw_inputs.length === 0) throw noParseableSettlementError(id);

  const live = {
    fetched_at: asOf,
    endpoints: [`https://gamma-api.polymarket.com/events?slug=${id}`],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    outcomes,
    total_volume: dlMeta.legs.reduce((s, l) => s + (l.volume ?? 0), 0),
    title: dlMeta.title,
    end_date: dlMeta.end_date,
    leg_labels: dlMeta.leg_labels ?? {},
  };
  const config = defaultDeadlineCdfConfig(id, dlMeta.title, dlMeta.end_date);
  const record = buildDeadlineCdfRecord(live, METHODOLOGY.version, config, lc, dlMeta.proof, undefined, HOSTED_VERCEL);

  const happened = record.snapshot.derived.happened;
  record.snapshot.derived.confidence = resolvedConfidence();
  record.snapshot.derived.narrative = `This market has resolved${happened ? ` — happened by ${happened.by}` : ''}. No further updates.`;

  validateRecord(record);
  return { record, lifecycle: lc, config };
}
