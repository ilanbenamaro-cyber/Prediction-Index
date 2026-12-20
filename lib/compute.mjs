// lib/compute.mjs — run the verified core/ pipeline for one market, on demand.
//
// Why this exists: the serverless function must produce a record the SAME way the
// cron does (ARCHITECTURE governing principle) — isotonic → firewall → validate →
// hash, in core/ — just invoked per-request with a per-market config and written
// to the Supabase cache instead of the filesystem. No metric is computed here; this
// only orchestrates core/. Pure of any DB/HTTP-response concern (the handler owns those).

// Data is IMPORTED (bundled into the JS), not read from disk at runtime — so the
// serverless function never ENOENTs on an un-traced file (see core/markets/manifest.mjs).
import METHODOLOGY from '../core/methodology.json' with { type: 'json' };
import ASSUMPTIONS from '../core/assumptions.json' with { type: 'json' };
// core/'s fetchers get their bytes from the shared ingest HTTP client (D3: no network I/O in core/).
import './ingest/core-transport.mjs';

import { fetchLiveSnapshot, countClosed, classifyMarketShape, fetchMarketMeta, fetchBinaryStatus, fetchBinaryMeta, fetchBinarySnapshot, fetchBucketStatus, fetchBucketMeta, fetchBucketPmfSnapshot, fetchTouchStatus, fetchTouchMeta, fetchTouchSnapshot, fetchCategoricalStatus, fetchCategoricalMeta, fetchCategoricalSnapshot, fetchEvent, marketShapeFromEvent, deadlineCdfMetaFromEvent, fetchDeadlineCdfSnapshot, dateOnlyLadder, survivalUnitFromMarkets } from '../core/fetch.js';
import { buildDeadlineCdfRecord } from '../core/deadline-cdf.js';
import { buildTouchRecord } from '../core/touch-record.js';

import { buildCategoricalRecord } from '../core/categorical.js';

import { applyRawOnly, conditionText } from '../core/bucket-guard.js';
import { defaultConfigForLadder } from '../core/market-config.js';

import { classifyLifecycle, LIFECYCLE } from '../core/lifecycle.js';
import { buildSnapshotRecord, attachAnalytics, attachScenarios, attachNarrative, assertSurvivalLadder, applyTailMassRule } from '../core/snapshot.js';
import { buildBinaryRecord } from '../core/binary.js';
import { validateRecord } from '../core/validate.js';
import { buildFreshness } from '../core/freshness.js';
import { HOSTED_VERCEL } from './freshness-schedule.mjs';
import { shapes, coverRegistry } from '../core/shapes/index.js';
import { pinnedConfigFor, survivalBootstrap } from '../core/shapes/survival.js';
// NOTE (freshness decoupling): the on-demand record builders below deliberately do NOT pass a
// freshness threshold, so they use the schedule's own (HOSTED_VERCEL: 17h). CACHE_TTL_HOURS (15min) is the
// SERVER cache-recompute horizon (decide-cache-action.mjs) — a different quantity from the user-facing
// staleness/trust threshold. Passing the 15min TTL as stale_after made every rail market read STALE
// ~15min after any cron/view (the rail reads cached stale_after without recomputing). See gotchas
// "price-match window ≠ liveness window" + decisions "Staleness threshold is a DERIVED function…".

// pinnedConfigFor / survivalBootstrap moved to core/shapes/survival.js (PR 3.5); re-exported for existing callers.
export { pinnedConfigFor, survivalBootstrap };
// The minimal resolved-record builders moved to lib/resolved-record.mjs (PR 3.6); re-exported for existing callers.
export { buildMinimalResolvedRecord } from './resolved-record.mjs';
import { resolveTransition, statusFromLegs, defaultBinaryConfig, defaultTouchConfig, defaultCategoricalConfig, defaultDeadlineCdfConfig } from './resolved-record.mjs';

/** Default probe deps: classify the shape through the shape registry (classifyMarketShape = the SAME router compute
 *  uses, a proven deadline ladder first), then that registry entry's lifecycle-status fetcher. Only the survival
 *  fetcher parses `$X` thresholds; the others read lifecycle signals without parsing, so a non-survival market never
 *  hits the survival parser (audit F1). A shape with no status fetcher (unsupported) falls back to survival, as
 *  before. Injected in tests. */
const REAL_PROBE_DEPS = {
  classifyShape: classifyMarketShape,
  statusFetchers: Object.fromEntries(shapes().filter((s) => s.fetchStatus)
    .map((s) => [s.kind, (slug) => s.fetchStatus(s.statusConfig(slug))])),
};

/**
 * Lifecycle (gamma-meta only, no CLOB) for a market — safe on resolved markets and on EVERY
 * market shape. We CLASSIFY the shape first (one gamma GET, no threshold parse) and then call the
 * shape's lifecycle-status fetcher. Before audit F1 this assumed a survival ladder and ran the
 * `$X` parser, which threw "Cannot parse threshold" on binary/categorical/touch/bucket markets —
 * 500ing the detail serve whenever a non-survival OPEN market took the PROBE path (within the
 * 15-min cache TTL but >60s since the last probe). Mirrors computeMarketRecord's classify-then-route.
 */
export async function probeLifecycle(eventSlug, deps = REAL_PROBE_DEPS) {
  const shape = await deps.classifyShape(eventSlug);
  const fetchStatus = deps.statusFetchers[shape] ?? deps.statusFetchers.survival;
  const status = await fetchStatus(eventSlug);
  return { status, lifecycle: classifyLifecycle(status, new Date().toISOString()) };
}

/**
 * Freeze a prior record under a non-OPEN lifecycle (no live pull) — mirrors the
 * retired v1 scripts/snapshot.js freezeRecord (deleted, CQ P1-7). Used when a market has resolved/closed.
 */
export function freezePriorRecord(prior, lifecycle) {
  const frozen = structuredClone(prior);
  frozen.methodology_version = METHODOLOGY.version;
  frozen.snapshot.lifecycle = lifecycle;
  frozen.snapshot.derived.freshness = buildFreshness(frozen.snapshot.fetched_at, null, undefined, lifecycle, HOSTED_VERCEL);
  validateRecord(frozen);
  return frozen;
}

/**
 * Compute (or freeze) the verified canonical record for a market on demand.
 *   { id, prior }  — prior = the last cached record (for the freeze path), or null.
 * Returns { record, lifecycle, config, writeReplace }. `writeReplace` is true ONLY when the record
 * keeps the prior's fetched_at (a degraded resolved-transition freeze, or a CLOSED_PENDING freeze
 * with a prior) — those writes MUST declare replace:true or lib/cache.writeRecord's upsert silently
 * no-ops on the (market_id, fetched_at) key. Throws { code } on a 404/409-class issue. Never returns
 * an unvalidated record (validateRecord runs before return).
 */
export async function computeMarketRecord({ id, prior = null }) {
  // Detect the FINE shape BEFORE any threshold parsing — fetchMarketMeta throws on a leg
  // whose question has no $threshold (binary, categorical, OR a bucket market's "not IPO"
  // leg), and a bucket/touch market is NOT a survival ladder, so each must route to its own
  // pipeline before probeLifecycle's strict parser runs.
  // A proven deadline ladder is tried FIRST (marketShapeFromEvent); the proof is sticky — read back from the
  // prior record (R1) and re-proven against the live event instead of proven afresh.
  const event = await fetchEvent(id);
  const { shape, proof } = marketShapeFromEvent(event, priorProofOf(prior), Date.now());
  return COMPUTE_BY_SHAPE[shape]({ id, prior, event, proof });
}

/** compute, per registry kind (core/shapes/index.js); coverRegistry fails loud at load if a kind is missing. */
const COMPUTE_BY_SHAPE = coverRegistry('computeMarketRecord', {
  deadline_cdf: computeDeadlineCdfRecord,
  binary: ({ id, prior }) => computeBinaryRecord({ id, prior }),
  directional_touch: ({ id, prior }) => computeTouchRecord({ id, prior }),
  bucket_pmf: ({ id, prior }) => computeBucketPmfRecord({ id, prior }),
  survival: ({ id, prior, event }) => computeSurvivalRecord({ id, prior, event }),
  unsupported: ({ id }) => {
    // 5.5: a MIXED board (some legs $-threshold, some not) fits no honest model — survival
    // would throw on the unparseable leg, categorical would de-vig non-exclusive outcomes
    // into a fabricated PMF. Fail EARLY with a friendly typed error: no compute, NO
    // market-row write (writes only happen after a successful compute).
    const e = /** @type {Error & { code?: any }} */ (new Error(`UNSUPPORTED_SHAPE: "${id}" is not one threshold ladder (it mixes $ and non-$ legs, repeats or combines thresholds, or prices ranges) — no honest model exists for this structure yet (shown as unsupported rather than shown wrong)`));
    e.code = 422;
    throw e;
  },
  // an all-$ board whose legs differ only by date and that did not prove (1.17.0): categorical, never de-vigged
  categorical: ({ id, prior, event }) => {
    const qs = (event.markets ?? []).map((m) => m?.question ?? '');
    return computeCategoricalRecord({ id, prior, dateLadder: qs.every((q) => q.includes('$')) && dateOnlyLadder(qs) });
  },
});

/** SURVIVAL ladder: lifecycle probe, then freeze / settle / full live pipeline. */
async function computeSurvivalRecord({ id, prior, event }) {
  const { status, lifecycle } = await probeLifecycle(id);
  if (!status || status.length < 2) {
    const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is not a usable threshold-ladder event`));
    e.code = 404;
    throw e;
  }

  // Non-OPEN: there are no live midpoints to pull.
  if (lifecycle.state !== LIFECYCLE.OPEN) {
    if (lifecycle.state === LIFECYCLE.RESOLVED) {
      // RESOLVED (with OR without a prior): settled truth, not a frozen live estimate — see
      // resolveTransition. A prior degrades to a freeze (writeReplace:true) only when no rung has
      // a parseable settled price; prior-less still 409s on that same failure.
      const legs = await fetchMarketMeta(survivalBootstrap(id));
      return resolveTransition('survival', legs, id, lifecycle, prior,
        () => ({ record: freezePriorRecord(prior, lifecycle), lifecycle, config: prior.snapshot?.lifecycleConfig ?? null }));
    }
    // CLOSED_PENDING: no settled truth exists yet — freeze semantics.
    if (!prior) {
      const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is ${lifecycle.state} with no prior record to freeze`));
      e.code = 409;
      throw e;
    }
    // Same no-op class the resolved freeze guards against: fetched_at is unchanged from the
    // prior, so the write MUST declare replace:true or the lifecycle stamp never persists.
    return { record: freezePriorRecord(prior, lifecycle), lifecycle, config: prior.snapshot?.lifecycleConfig ?? null, writeReplace: true };
  }

  // OPEN: full live pipeline.
  const config = pinnedConfigFor(id) ?? genericSurvivalConfig(id, status.map((s) => s.threshold), survivalUnitFromMarkets(event.markets).unit, event?.title);
  const live = await fetchLiveSnapshot(config);
  const anomalies = { stale: false, closedCount: countClosed(live.status), liquidityDrop: null };
  const record = buildSnapshotRecord(live, METHODOLOGY.version, anomalies, config, lifecycle, undefined, HOSTED_VERCEL);
  applyTailMassRule(record, config); // 1.17.0: generic ladders only — open tails > 20% → no mean, reliability LOW
  assertSurvivalLadder(record, id); // 1.17.0: repeated thresholds or a negative mean → typed 422, never served
  attachAnalytics(record, { priors: {}, config }); // no history priors on-demand (2a)
  if (config.scenarios) attachScenarios(record, ASSUMPTIONS);
  else record.assumptions_version = null;
  attachNarrative(record, { config });
  validateRecord(record); // schema + invariants + firewall + lifecycle — never cache unvalidated
  return { record, lifecycle, config, writeReplace: false };
}

/** A generic (unpinned) survival config: absolute-dollar thresholds as mantissas in the ladder's unit. */
function genericSurvivalConfig(id, thresholds, unit, title = null) {
  // name stays the slug (it feeds the stored narrative); the gamma title rides on asset.title (schema 2.7.0, PR 5.4)
  const config = defaultConfigForLadder(thresholds, { id, event_slug: id, name: id, unit_prefix: '$', unit_suffix: unit, title });
  config.threshold.parser = 'money';
  return config;
}

/** The sticky Proof stored in a prior deadline_cdf record (derived.timing.basis), or null. Only the Proof fields
 *  are read back (basis also carries legs_priced/legs_total); not_comparable is recomputed by reproveLadder. */
function priorProofOf(prior) {
  const d = prior?.snapshot?.derived;
  if (d?.kind !== 'deadline_cdf') return null;
  const b = d.timing?.basis;
  if (!b) return null;
  return { rules_form: b.rules_form, proven_at: b.proven_at, curve_legs: b.curve_legs, not_comparable: [] };
}

/** A MarketConfig for a binary market — name/resolves come from gamma; kind drives
 *  the cache (markets.kind='binary') and the rail/detail rendering branch. */
/** Freeze a prior BINARY record under a non-OPEN lifecycle (no live pull), mirroring
 *  freezePriorRecord. Reconstructs a kind:'binary' config from the prior's asset. */
function freezeBinaryPriorRecord(prior, lifecycle, id) {
  const frozen = structuredClone(prior);
  frozen.methodology_version = METHODOLOGY.version;
  frozen.snapshot.lifecycle = lifecycle;
  frozen.snapshot.derived.freshness = buildFreshness(frozen.snapshot.fetched_at, null, undefined, lifecycle, HOSTED_VERCEL);
  validateRecord(frozen);
  const a = prior.asset ?? {};
  const config = { id: a.id ?? id, name: a.name ?? id, title: a.title ?? null, kind: 'binary', platform: a.platform ?? 'prediction index', market_url: a.market_url, resolves: a.resolves };
  return { record: frozen, lifecycle, config };
}

/** Compute (or freeze) a BINARY market record. Lifecycle is classified from gamma meta
 *  (no threshold parse); non-OPEN freezes the prior, OPEN runs fetchBinarySnapshot. */
async function computeBinaryRecord({ id, prior = null }) {
  const status = await fetchBinaryStatus({ event_slug: id });
  const lifecycle = classifyLifecycle(status, new Date().toISOString());

  if (lifecycle.state !== LIFECYCLE.OPEN) {
    if (lifecycle.state === LIFECYCLE.RESOLVED) {
      // RESOLVED (with OR without a prior): settled truth from gamma's outcomePrices — a resolved
      // binary market ALWAYS caches its final settlement, never a stale frozen live estimate (see
      // resolveTransition). A prior degrades to a freeze only when settled prices are unparseable.
      const meta = await fetchBinaryMeta({ event_slug: id });
      return resolveTransition('binary', meta, id, lifecycle, prior, () => freezeBinaryPriorRecord(prior, lifecycle, id));
    }
    // CLOSED_PENDING (trading ended, UMA unconfirmed → no settled outcome and no live prices)
    // genuinely can't be built → still 409 with no prior.
    if (!prior) {
      const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is ${lifecycle.state} with no prior record to freeze`));
      e.code = 409;
      throw e;
    }
    return { ...freezeBinaryPriorRecord(prior, lifecycle, id), writeReplace: true };
  }

  const live = await fetchBinarySnapshot({ event_slug: id });
  const config = defaultBinaryConfig(id, live.title, live.end_date);
  const record = buildBinaryRecord(live, METHODOLOGY.version, config, lifecycle, undefined, HOSTED_VERCEL);
  validateRecord(record); // schema (binary branch) + lifecycle — never cache unvalidated
  return { record, lifecycle, config, writeReplace: false };
}

/**
 * Compute (or freeze) a BUCKET-PMF market record (Bitcoin, Anthropic IPO). The market is a
 * disjoint-interval PMF; fetchBucketPmfSnapshot de-vigs it and derives a survival ladder, so
 * the record is ladder-SHAPED (stored kind 'threshold_ladder', rendered by the ladder detail
 * view) — reusing buildSnapshotRecord/attachAnalytics/attachNarrative. Two overrides: the
 * headline mean is the PMF expectation (bounded — fixes the survival-tail blowup, Bug 2), and
 * total_volume is the true Σ of all bucket volumes. Units are the ladder's own (Bug 1).
 */
async function computeBucketPmfRecord({ id, prior = null }) {
  const status = await fetchBucketStatus({ event_slug: id });
  const lifecycle = classifyLifecycle(status, new Date().toISOString());

  if (lifecycle.state !== LIFECYCLE.OPEN) {
    if (lifecycle.state === LIFECYCLE.RESOLVED) {
      // RESOLVED (with OR without a prior): settled truth from the per-bucket outcomePrices — see
      // resolveTransition. A prior degrades to a freeze only when no bucket has a parseable
      // settled price.
      const meta = await fetchBucketMeta({ event_slug: id });
      return resolveTransition('bucket_pmf', meta, id, lifecycle, prior,
        () => ({ record: freezePriorRecord(prior, lifecycle), lifecycle, config: prior.snapshot?.lifecycleConfig ?? null }));
    }
    // CLOSED_PENDING (no settled outcome yet) still 409s with no prior.
    if (!prior) {
      const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is ${lifecycle.state} with no prior record to freeze`));
      e.code = 409;
      throw e;
    }
    return { record: freezePriorRecord(prior, lifecycle), lifecycle, config: prior.snapshot?.lifecycleConfig ?? null, writeReplace: true };
  }

  const live = await fetchBucketPmfSnapshot({ event_slug: id });
  const config = defaultConfigForLadder(
    live.markets.map((m) => m.threshold),
    {
      id, event_slug: id, name: live.title || id, title: live.title ?? null, platform: 'prediction index',
      market_url: `https://polymarket.com/event/${id}`,
      resolves: live.end_date ? live.end_date.slice(0, 10) : null,
      // Percentage-denominated buckets read "2%" (no '$' prefix); dollar buckets read "$1.8T".
      unit_prefix: live.unit === '%' ? '' : '$', unit_suffix: live.unit,
    }
  );
  const anomalies = { stale: false, closedCount: countClosed(live.status), liquidityDrop: null };
  const record = buildSnapshotRecord(live, METHODOLOGY.version, anomalies, config, lifecycle, undefined, HOSTED_VERCEL);
  attachAnalytics(record, { priors: {}, config }); // no history priors on-demand
  record.assumptions_version = null; // bucket markets carry no Tier-2 scenarios
  attachNarrative(record, { config });

  const d = record.snapshot.derived;
  d.implied_mean = live.pmf_mean; // PMF expectation, not the survival-tail mean
  d.total_volume = live.total_volume; // true Σ bucket volume (the per-boundary value is a liquidity proxy)
  d.market_shape = 'bucket_pmf'; // provenance marker (additive; kind stays 'threshold_ladder')
  // 1.18.0 mass guard (core/bucket-guard.js). All fields omit-when-absent: an ordinary board is unchanged.
  const guard = live.bucket_guard ?? null;
  if (guard?.raw_only) {
    applyRawOnly(record, guard, live.buckets_raw);
  } else {
    if (live.weightless_buckets?.length) d.weightless_buckets = live.weightless_buckets;
    if (guard) {
      d.bucket_guard = guard;
      const p = guard.condition.probability;
      d.narrative = `Conditional on ${conditionText(guard.condition)} (market: ${(p * 100).toFixed(p < 0.1 ? 2 : 1)}%): ${d.narrative}`;
    }
  }
  validateRecord(record); // schema + invariants + firewall + lifecycle — never cache unvalidated
  return { record, lifecycle, config, writeReplace: false };
}

/** A MarketConfig for a directional-touch market (kind drives the cache + the touch view). */
/** Freeze a prior TOUCH record under a non-OPEN lifecycle (no live pull), mirroring the
 *  binary freeze: reconstruct a kind:'directional_touch' config from the prior's asset. */
function freezeTouchPriorRecord(prior, lifecycle, id) {
  const frozen = structuredClone(prior);
  frozen.methodology_version = METHODOLOGY.version;
  frozen.snapshot.lifecycle = lifecycle;
  frozen.snapshot.derived.freshness = buildFreshness(frozen.snapshot.fetched_at, null, undefined, lifecycle, HOSTED_VERCEL);
  validateRecord(frozen);
  const a = prior.asset ?? {};
  const config = { id: a.id ?? id, name: a.name ?? id, title: a.title ?? null, kind: 'directional_touch', platform: a.platform ?? 'prediction index', market_url: a.market_url, resolves: a.resolves };
  return { record: frozen, lifecycle, config };
}

/**
 * Compute (or freeze) a DIRECTIONAL-TOUCH market record (WTI/Silver "(LOW)/(HIGH) hit $X").
 * Not a survival ladder — buildTouchRecord produces { kind:'directional_touch', implied_range,
 * high_series, low_series, … } rendered by the dedicated touch view. Lifecycle from gamma meta.
 */
async function computeTouchRecord({ id, prior = null }) {
  const status = await fetchTouchStatus({ event_slug: id });
  const lifecycle = classifyLifecycle(status, new Date().toISOString());

  if (lifecycle.state !== LIFECYCLE.OPEN) {
    if (lifecycle.state === LIFECYCLE.RESOLVED) {
      // RESOLVED (with OR without a prior): settled truth from the HIGH/LOW touch outcomes — see
      // resolveTransition. A prior degrades to a freeze only when no leg has a parseable
      // settled price.
      const meta = await fetchTouchMeta({ event_slug: id });
      return resolveTransition('directional_touch', meta, id, lifecycle, prior, () => freezeTouchPriorRecord(prior, lifecycle, id));
    }
    // CLOSED_PENDING still 409s with no prior.
    if (!prior) {
      const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is ${lifecycle.state} with no prior record to freeze`));
      e.code = 409;
      throw e;
    }
    return { ...freezeTouchPriorRecord(prior, lifecycle, id), writeReplace: true };
  }

  const live = await fetchTouchSnapshot({ event_slug: id });
  const config = defaultTouchConfig(id, live.title, live.end_date);
  const record = buildTouchRecord(live, METHODOLOGY.version, config, lifecycle, undefined, HOSTED_VERCEL);
  validateRecord(record); // schema (touch branch) + lifecycle — never cache unvalidated
  return { record, lifecycle, config, writeReplace: false };
}

/** A MarketConfig for a categorical market (kind drives the cache + the categorical view). */
/** Freeze a prior CATEGORICAL record under a non-OPEN lifecycle (no live pull). */
function freezeCategoricalPriorRecord(prior, lifecycle, id) {
  const frozen = structuredClone(prior);
  frozen.methodology_version = METHODOLOGY.version;
  frozen.snapshot.lifecycle = lifecycle;
  frozen.snapshot.derived.freshness = buildFreshness(frozen.snapshot.fetched_at, null, undefined, lifecycle, HOSTED_VERCEL);
  validateRecord(frozen);
  const a = prior.asset ?? {};
  const config = { id: a.id ?? id, name: a.name ?? id, title: a.title ?? null, kind: 'categorical', platform: a.platform ?? 'prediction index', market_url: a.market_url, resolves: a.resolves };
  return { record: frozen, lifecycle, config };
}

/**
 * Compute (or freeze) a CATEGORICAL market record (named mutually-exclusive outcomes, e.g.
 * "How many Fed rate cuts in 2026?"). Not a survival ladder — buildCategoricalRecord de-vigs
 * the YES-midpoint PMF into { kind:'categorical', outcomes, dominant_outcome, entropy, … }
 * rendered by the dedicated categorical view. Lifecycle from gamma meta (no threshold parse).
 */
async function computeCategoricalRecord({ id, prior = null, dateLadder = false }) {
  const status = await fetchCategoricalStatus({ event_slug: id });
  const lifecycle = classifyLifecycle(status, new Date().toISOString());

  if (lifecycle.state !== LIFECYCLE.OPEN) {
    if (lifecycle.state === LIFECYCLE.RESOLVED) {
      // RESOLVED (with OR without a prior): settled truth from the per-outcome prices — see
      // resolveTransition. A prior degrades to a freeze only when no outcome has a parseable
      // settled price.
      const meta = await fetchCategoricalMeta({ event_slug: id });
      return resolveTransition('categorical', meta, id, lifecycle, prior, () => freezeCategoricalPriorRecord(prior, lifecycle, id));
    }
    // CLOSED_PENDING still 409s with no prior.
    if (!prior) {
      const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is ${lifecycle.state} with no prior record to freeze`));
      e.code = 409;
      throw e;
    }
    return { ...freezeCategoricalPriorRecord(prior, lifecycle, id), writeReplace: true };
  }

  const live = await fetchCategoricalSnapshot({ event_slug: id });
  if (dateLadder) live.unproven_date_ladder = true; // routing evidence only: never in raw_inputs
  const config = defaultCategoricalConfig(id, live.title, live.end_date);
  const record = buildCategoricalRecord(live, METHODOLOGY.version, config, lifecycle, undefined, HOSTED_VERCEL);
  validateRecord(record); // schema (categorical branch) + lifecycle — never cache unvalidated
  return { record, lifecycle, config, writeReplace: false };
}

/** A MarketConfig for a proven deadline ladder (kind drives markets.kind + the timing view). */
/** Freeze a prior DEADLINE_CDF record under a non-OPEN lifecycle (no live pull). */
function freezeDeadlineCdfPriorRecord(prior, lifecycle, id) {
  const frozen = structuredClone(prior);
  frozen.methodology_version = METHODOLOGY.version;
  frozen.snapshot.lifecycle = lifecycle;
  frozen.snapshot.derived.freshness = buildFreshness(frozen.snapshot.fetched_at, null, undefined, lifecycle, HOSTED_VERCEL);
  validateRecord(frozen);
  const a = prior.asset ?? {};
  const config = { id: a.id ?? id, name: a.name ?? id, title: a.title ?? null, kind: 'deadline_cdf', platform: a.platform ?? 'prediction index', market_url: a.market_url, resolves: a.resolves };
  return { record: frozen, lifecycle, config };
}

/**
 * Compute (or freeze) a proven DEADLINE LADDER record (kind 'deadline_cdf'). `event` is the full gamma event the
 * router proved on and `proof` its (re-)proof — no second gamma GET. Lifecycle from that event's legs (gamma
 * only, before any CLOB call — D8), exactly as the categorical route classifies the same board; only the proof's
 * legs (curve + not_comparable) are priced.
 */
async function computeDeadlineCdfRecord({ id, prior = null, event, proof }) {
  const meta = deadlineCdfMetaFromEvent(event, proof);
  const lifecycle = classifyLifecycle(statusFromLegs(meta.all_legs), new Date().toISOString());

  if (lifecycle.state !== LIFECYCLE.OPEN) {
    if (lifecycle.state === LIFECYCLE.RESOLVED) {
      return resolveTransition('deadline_cdf', meta, id, lifecycle, prior, () => freezeDeadlineCdfPriorRecord(prior, lifecycle, id));
    }
    if (!prior) {
      const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is ${lifecycle.state} with no prior record to freeze`));
      e.code = 409;
      throw e;
    }
    return { ...freezeDeadlineCdfPriorRecord(prior, lifecycle, id), writeReplace: true };
  }

  const live = await fetchDeadlineCdfSnapshot(meta, id);
  const config = defaultDeadlineCdfConfig(id, live.title, live.end_date);
  const record = buildDeadlineCdfRecord(live, METHODOLOGY.version, config, lifecycle, proof, undefined, HOSTED_VERCEL);
  validateRecord(record); // schema (deadline_cdf branch) + lifecycle — never cache unvalidated
  return { record, lifecycle, config, writeReplace: false };
}
