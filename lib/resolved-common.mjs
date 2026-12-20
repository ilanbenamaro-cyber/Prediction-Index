// lib/resolved-common.mjs — the per-kind default configs and the small shared pieces of a RESOLVED record (outcome /
// settlement labels, the resolved confidence block, statusFromLegs, the no-parseable-settlement error). Split out of
// lib/resolved-record.mjs (PR 3.6: no source file over 600 lines; moved verbatim). Pure: no I/O.

export function defaultBinaryConfig(id, title = null, endDate = null) {
  return {
    id,
    event_slug: id,
    name: title || id,
    title: title || null,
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
    title: title || null,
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
    title: title || null,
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
    title: title || null,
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
export function resolvedOutcomeLabel(lifecycle) {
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
export function ladderSettlementLabel(lifecycle, prefix = '$', suffix = '') {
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
export function touchSettlementLabel(high, low, unit = '') {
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
export function resolvedConfidence() {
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
export function noParseableSettlementError(id) {
  const e = /** @type {Error & { code?: any }} */ (new Error(`"${id}" is RESOLVED with no parseable settled prices — cannot build a record`));
  e.code = 409;
  return e;
}
