// core/history/derive.js — PURE per-market history derivations (PR 3.6, CQ P2-1; D3: formulas live in core/).
// Moved verbatim from lib/market-history.mjs. No DB, no env, no I/O: every function takes history rows
// (lib/history-store.mjs reads and writes them) and returns plain values. Unit-tested in test/market-history.test.js.
//
// THE RULE the UI relies on: a series shorter than the minimum returns an explicit
// { status:'collecting', days_have, days_needed } — never dashes, never a fabricated number.

import { shapeByKind } from '../shapes/index.js';

export const MIN_VELOCITY_DAYS = 7;
export const MIN_DISPERSION_DAYS = 30;
const DAY_MS = 86_400_000;
const TREND_DEADBAND = 0.01; // <1% net move over the window reads as "steady" (1pp for binary)
const DISPERSION_DEADBAND = 0.01; // <1% IQR-width change reads as "stable"

// ── pure helpers ──────────────────────────────────────────────────────────────

/** Integer UTC day index for a 'YYYY-MM-DD' snapshot_date (stable, timezone-free). */
function dayIndex(snapshotDate) {
  return Math.round(Date.parse(`${snapshotDate}T00:00:00Z`) / DAY_MS);
}

/** Ordinary least-squares slope of y over x. null if <2 points or no horizontal span. */
export function linregSlope(points) {
  const pts = points ?? [];
  if (pts.length < 2) return null;
  const n = pts.length;
  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0;
  for (const { x, y } of pts) {
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const denom = n * sxx - sx * sx;
  if (denom === 0) return null; // all x identical
  return (n * sxy - sx * sy) / denom;
}

/** A row kind's headline MODE from the shape registry (core/shapes/*.js `headline`): 'probability' | 'dominant' |
 *  'curve' | 'touch_range' | 'median', or null for a kind the registry does not know (legacy 'threshold_ladder'). */
export const headlineMode = (kind) => shapeByKind(kind)?.headline ?? null;
/** Modes whose headline is a 0..1 probability (absolute-pp jumps, no IQR dispersion). */
const PROB_MODES = new Set(['probability', 'dominant', 'curve']);

/** The history column each headline mode reads; anything else (median, legacy kinds) → implied_median. */
const HEADLINE_BY_MODE = {
  probability: (row) => row.probability ?? null,
  // deadline_cdf ('curve') stores adjusted F(last curve leg) in the SAME dominant_prob column the nested-deadline
  // categorical boards use (longest-horizon raw probability), so a market that flips between the kinds stays one series.
  dominant: (row) => row.dominant_prob ?? null,
  curve: (row) => row.dominant_prob ?? null,
  touch_range: (row) => {
    // Both bounds → the range midpoint. A ONE-SIDED market (HIGH-only "hit $X" → no LOW crossover,
    // or LOW-only → no HIGH) has one bound null by construction; track the single available
    // crossover so its trend still charts (else velocity/chart stay empty forever, even with full
    // history — the gap the Anthropic backfill exposed). Neither bound → null (truly no signal).
    const lo = row.touch_range_lo,
      hi = row.touch_range_hi;
    if (lo != null && hi != null) return (lo + hi) / 2;
    return hi ?? lo ?? null;
  },
};

/** The headline scalar a market's velocity tracks, by the row kind's registry headline mode:
 *  survival/bucket_pmf → implied_median; binary → YES probability; categorical/deadline_cdf → dominant_prob;
 *  directional_touch → the implied-range midpoint (null if a bound is missing). */
export function headlineValue(row) {
  if (!row) return null;
  const read = HEADLINE_BY_MODE[headlineMode(row.kind)];
  return read ? read(row) : (row.implied_median ?? null); // survival | bucket_pmf | legacy
}

/** P(>threshold) at a stored ladder snapshot (the adjusted survival prob). null if absent. */
export function ladderProbAt(record, threshold) {
  const ms = record?.snapshot?.derived?.markets ?? [];
  const m = ms.find((x) => x.threshold === threshold);
  return m && m.prob != null ? m.prob : null;
}

/** IQR width (p75 − p25) at a stored ladder snapshot. null if absent. */
function iqrWidth(record) {
  const iqr = record?.snapshot?.derived?.iqr;
  if (iqr == null) return null;
  if (typeof iqr === 'number') return iqr;
  if (iqr.p25 != null && iqr.p75 != null) return iqr.p75 - iqr.p25;
  return null;
}

// Increment 2: two daily crons (02:00 + 18:00 UTC) can write TWO rows per market per day. The
// US-hours capture (18:00 UTC ≈ 1–2pm ET) is the higher-liquidity, better datapoint, so when a day
// has both we PREFER the one nearest US peak. snapshot_hour: 18 = US cron, 2 = off-peak cron, 0 =
// backfill / legacy single-daily rows. Frozen history carries no snapshot_hour (→ 0), so a
// one-row-per-day series collapses to itself — the pinned record's Gate 3 stays byte-identical.
const US_PEAK_HOUR = 18;

// fix/resolved-transition-settled-truth: a resolution's final row (source='transition') must win
// its day over EITHER a cron capture or a backfill reconstruction — it's the settled truth, not an
// estimate, and it's the last thing that will ever be recorded for this market. Ranked ABOVE the
// hour-distance tiebreak (checked first), so a same-day transition can never lose to a nearer-peak
// cron row. Legacy rows predating the `source` column carry no value → default to 'cron' rank.
const SOURCE_RANK = { transition: 2, cron: 1, backfill: 0 };
const sourceRank = (source) => SOURCE_RANK[source] ?? SOURCE_RANK.cron;

/** Is capture `a` a better datapoint than `b`? Precedence: source (transition > cron > backfill),
 *  then nearest-US-peak hour, then (tie) the later hour. */
function prefersCapture(a, b) {
  const ra = sourceRank(a.source),
    rb = sourceRank(b.source);
  if (ra !== rb) return ra > rb;
  const da = Math.abs((a.snapshot_hour ?? 0) - US_PEAK_HOUR);
  const db = Math.abs((b.snapshot_hour ?? 0) - US_PEAK_HOUR);
  if (da !== db) return da < db;
  return (a.snapshot_hour ?? 0) > (b.snapshot_hour ?? 0);
}

/** PURE: collapse history rows to ONE row per UTC date (a same-day resolution 'transition' row wins
 *  first; otherwise the nearest-US-peak capture wins — so a cron capture at hour 15/19 beats an
 *  hour-0 backfill reconstruction of the same day), ascending by date. Since migration 0009 the
 *  unique key is (market_id, snapshot_date, snapshot_hour), so a date can legitimately carry a
 *  backfill row PLUS cron rows; every consumer wants one point per day. Exported for the dedup
 *  tests and reused by ordered(). */
export function collapseDaily(history) {
  const byDate = new Map();
  for (const r of history ?? []) {
    const prev = byDate.get(r.snapshot_date);
    if (!prev || prefersCapture(r, prev)) byDate.set(r.snapshot_date, r);
  }
  return [...byDate.values()].sort((a, b) => dayIndex(a.snapshot_date) - dayIndex(b.snapshot_date));
}

/** Rows ascending by day, COLLAPSED to one row per UTC date (the nearest-US-peak capture wins),
 *  with a precomputed integer day index attached. */
export function ordered(history) {
  return deadlineCdfSegment(collapseDaily(history)).map((r) => ({ ...r, _x: dayIndex(r.snapshot_date) }));
}

/** A categorical row's exclusivity MODE (5.6 guard): 'exclusive' (de-vig PMF era) vs the
 *  guarded verdicts. Non-categorical rows are mode-constant by construction. */
function exclusivityMode(row) {
  return row?.record?.snapshot?.derived?.exclusivity?.verdict ?? 'exclusive';
}

/** A row a deadline_cdf series can carry: the cdf rows themselves and nested-deadline categorical rows (the same
 *  board before it was proven; their headline is the same 0..1 dominant_prob column). */
const cdfComparable = (r) => r?.kind === 'deadline_cdf' || (r?.kind === 'categorical' && exclusivityMode(r) === 'nested_deadline');

/** PURE (final review F1/F2): for a market whose LATEST row is deadline_cdf, trim ordered rows to the trailing run
 *  that is one series: deadline_cdf rows and nested-deadline categorical rows only (survival $ rows written by the
 *  old router, exclusive categorical rows, anything else → cut). A categorical↔deadline_cdf boundary is a cut too
 *  unless dominant_outcome is the same leg on both sides: the nested headline is the raw price of the
 *  longest-horizon leg, the cdf headline the adjusted chance at the last CURVE leg — a different leg is a different
 *  number, and stepping between them is not a market move; the same holds for a deadline_cdf→deadline_cdf change of
 *  the last curve leg (R15). Rows with no headline are skipped when comparing. Any other latest kind → the rows untouched (same
 *  array). Every derivation (via ordered) and the page's headline points use this one rule. */
export function deadlineCdfSegment(rows) {
  if (!Array.isArray(rows) || rows.length === 0 || rows[rows.length - 1].kind !== 'deadline_cdf') return rows;
  // The run's leg: the nearest LATER row that has a dominant_outcome (R15: rows with no headline are skipped when
  // comparing — one unpriced day must not reset the series, nor bridge two different legs).
  const last = rows[rows.length - 1];
  let leg = last.dominant_outcome ?? null,
    legKind = leg != null ? last.kind : null;
  let start = rows.length - 1;
  while (start > 0) {
    const prev = rows[start - 1];
    if (!cdfComparable(prev)) break;
    const out = prev.dominant_outcome ?? null;
    // nested categorical → nested categorical keeps its pre-existing (uncompared) continuity
    const compared = !(prev.kind === 'categorical' && legKind === 'categorical');
    if (compared) {
      if (out == null) {
        if (headlineValue(prev) != null) break; // a headline of unknown leg: cannot be shown to be the same series
      } else if (leg != null && out !== leg) break; // R15 / F2: another leg is another number, not a market move
    }
    if (out != null) {
      leg = out;
      legKind = prev.kind;
    }
    start--;
  }
  return rows.slice(start);
}

/** MODE SEGMENTATION (5.6 guard): trim ordered categorical rows to the LATEST run of a
 *  constant exclusivity mode. A guard transition changes the SEMANTICS of the tracked
 *  values (fabricated de-vig → honest raw) — deriving across it would render our own
 *  bug as a market move, and detectJumps would narrate it ("post-jump velocity") — a
 *  fabrication with a story attached. Same reason band-edge flapping (a board
 *  oscillating around the exclusive-sum band across snapshots) must never read as
 *  volatility. Non-categorical histories pass through untouched. */
export function latestModeSegment(rows) {
  if (rows.length === 0 || rows[rows.length - 1].kind !== 'categorical') return rows;
  const mode = exclusivityMode(rows[rows.length - 1]);
  let start = rows.length - 1;
  while (start > 0 && exclusivityMode(rows[start - 1]) === mode) start--;
  return rows.slice(start);
}

/** The capture window of the most recent datapoint, for the "Using US-hours snapshot" display note.
 *  'us-hours' (afternoon UTC capture), 'off-peak' (early-UTC capture), or null (backfill/legacy). */
export function latestSnapshotWindow(history) {
  const rows = ordered(history);
  if (rows.length === 0) return null;
  const h = rows[rows.length - 1].snapshot_hour ?? 0;
  if (h >= 12) return 'us-hours';
  if (h >= 1) return 'off-peak';
  return null;
}

// Increment 4: jump detection. Prediction markets move in JUMPS (news breaks) then plateau, so a
// linear regression reads a 3-week-old jump as "rising fast" when the market has actually converged.
// We find the latest single-day jump and, when it's recent, compute velocity on POST-JUMP data only.
const JUMP_THRESHOLD = 0.08; // 8pp for prob-kinds (binary/categorical); 8% of value for the rest
const JUMP_RECENT_DAYS = 21; // a jump within 3 weeks is still analytically relevant (operator)
const JUMP_STABLE_FRACTION = 0.5; // post-jump σ < ½·|jump| → the market has converged (stable since)

// REFINEMENT 1 (fix/resolved-transition-settled-truth): a resolution's final row (source='transition')
// jumps the headline straight to the settled 0/1 (e.g. dominant 0.589 → 1.0) — a real, honest step,
// but NOT a market move; nobody traded it there, it's the outcome. Left unfiltered, detectJumps/
// deriveVelocity/headlineChange/deriveBiggestMoves would narrate a ~41pt "move" that never happened
// as trading. Mirrors the 5.6 `latestModeSegment` precedent (a guard transition isn't a market move
// either) — this is a NARRATION-only filter: the CHART series (deriveChartSeries et al.) still plots
// the row; the step should render, it just must never be counted/labeled as price action.

/** PURE: drop rows whose source is 'transition' (the resolution stamp) — for derivations that
 *  NARRATE movement (jumps, velocity, headline deltas, biggest-movers). Never applied to chart
 *  series, which must still render the settlement step. Legacy rows with no `source` column pass
 *  through unfiltered (source undefined ≠ 'transition'). */
export function stripResolutionRows(rows) {
  return (rows ?? []).filter((r) => r.source !== 'transition');
}

/** Population standard deviation (0 for <2 points). */
function stdDev(arr) {
  if (!arr || arr.length < 2) return 0;
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length);
}

// ── derive functions (pure) ─────────────────────────────────────────────────

/**
 * Detect the most recent single-day JUMP in the headline series. A jump exceeds JUMP_THRESHOLD:
 * 8pp absolute for prob-kinds (binary/categorical), 8% of the prior value for value-kinds. Returns
 * { hasRecentJump } and, when a jump exists, { jumpDate, jumpMagnitude, daysSinceJump, postJumpStdDev,
 * stable } — `stable` is post-jump σ < ½·|jump| (the market converged after the move). `hasRecentJump`
 * gates on the jump being within `recentDays`. Pure; no jump (or <2 points) → { hasRecentJump:false }.
 */
export function detectJumps(history, { threshold = JUMP_THRESHOLD, recentDays = JUMP_RECENT_DAYS } = {}) {
  // 5.6: a guard transition is not a jump; REFINEMENT 1: neither is the final resolution row.
  const rows = stripResolutionRows(latestModeSegment(ordered(history)));
  const kind = rows.length ? rows[rows.length - 1].kind : null;
  const isProb = PROB_MODES.has(headlineMode(kind));
  const pts = rows.map((r) => ({ x: r._x, y: headlineValue(r), date: r.snapshot_date })).filter((p) => p.y != null);
  if (pts.length < 2) return { hasRecentJump: false };
  let last = null;
  for (let i = 1; i < pts.length; i++) {
    const delta = pts[i].y - pts[i - 1].y;
    const bound = isProb ? threshold : threshold * Math.max(Math.abs(pts[i - 1].y), 1e-9);
    if (Math.abs(delta) > bound) last = { x: pts[i].x, date: pts[i].date, magnitude: delta };
  }
  if (!last) return { hasRecentJump: false };
  const maxX = pts[pts.length - 1].x;
  const daysSinceJump = maxX - last.x;
  const postJumpStdDev = stdDev(pts.filter((p) => p.x >= last.x).map((p) => p.y));
  return {
    hasRecentJump: daysSinceJump <= recentDays,
    jumpDate: last.date,
    jumpMagnitude: last.magnitude,
    daysSinceJump,
    postJumpStdDev,
    stable: postJumpStdDev < JUMP_STABLE_FRACTION * Math.abs(last.magnitude),
  };
}

/**
 * Velocity of the headline value. JUMP-AWARE (Increment 4): with NO recent jump it's the linear
 * regression over the most recent MIN_VELOCITY_DAYS-day window (gradual drift). With a recent jump it
 * computes the slope on POST-JUMP data only and reports 'converged' (post-jump σ small → stable since)
 * or 'volatile' (still moving) — carrying a `jump` descriptor for the card + narrative. Returns
 * { status:'collecting', … } below the minimum.
 */
export function deriveVelocity(history) {
  // 5.6: never derive across a guard transition; REFINEMENT 1: nor across the resolution row.
  const rows = stripResolutionRows(latestModeSegment(ordered(history)));
  const kind = rows.length ? rows[rows.length - 1].kind : null;
  const pts = rows.map((r) => ({ x: r._x, y: headlineValue(r) })).filter((p) => p.y != null);
  if (pts.length < MIN_VELOCITY_DAYS) {
    return { status: 'collecting', days_have: pts.length, days_needed: MIN_VELOCITY_DAYS };
  }
  const jump = detectJumps(history);
  if (jump.hasRecentJump) {
    // Drift on POST-JUMP data only, CLIPPED to the last MIN_VELOCITY_DAYS (the labeled "7d" period):
    // the window never spans the jump (start ≥ jump day) and never exceeds the labeled period (start
    // ≥ maxX − 6), so a jump up to 21d old can't silently regress over a much-wider-than-7d window
    // while the card still reads "7d".
    const jx = dayIndex(jump.jumpDate);
    const maxX = pts[pts.length - 1].x;
    const post = pts.filter((p) => p.x >= Math.max(jx, maxX - (MIN_VELOCITY_DAYS - 1)));
    const slope = linregSlope(post);
    const change = post.length >= 2 ? post[post.length - 1].y - post[0].y : 0;
    const trend = jump.stable ? 'converged' : 'volatile';
    return { status: 'ok', kind, slope, trend, period: `${MIN_VELOCITY_DAYS}d`, change, days_have: pts.length, jump };
  }
  const maxX = pts[pts.length - 1].x;
  const win = pts.filter((p) => p.x >= maxX - (MIN_VELOCITY_DAYS - 1));
  const slope = linregSlope(win);
  const yFirst = win[0].y,
    yLast = win[win.length - 1].y;
  const change = yLast - yFirst;
  const denom = kind === 'binary' ? 1 : Math.max(Math.abs(yFirst), 1e-9);
  const rel = change / denom;
  const trend = Math.abs(rel) < TREND_DEADBAND ? 'steady' : rel > 0 ? 'rising' : 'falling';
  return { status: 'ok', kind, slope, trend, period: `${MIN_VELOCITY_DAYS}d`, change, days_have: pts.length };
}

/** The direction of a stored 0..1 score series (`column` on each ordered row) — 'rising' /
 *  'falling' / 'steady', or null below 2 finite points. A <0.05 net move reads as steady. Legacy
 *  history rows (pre-0010) have null reliability_score/liquidity_score → those dimensions return
 *  null ("collecting") until the split columns accrue, never a fabricated trend. */
function scoreTrend(history, column) {
  const rows = ordered(history);
  const pts = rows.map((r) => r[column]).filter((s) => s != null && Number.isFinite(s));
  if (pts.length < 2) return null;
  const net = pts[pts.length - 1] - pts[0];
  if (Math.abs(net) < 0.05) return 'steady';
  return net > 0 ? 'rising' : 'falling';
}

/** Increment 5 / confidence split: the RELIABILITY-score trend over the stored series. Feeds the
 *  narrative cross-signal synthesis (e.g. "rising median but FALLING reliability") — the trend claim
 *  is about whether the NUMBER is trustworthy, so it keys off reliability, not liquidity. */
export function deriveReliabilityTrend(history) {
  return scoreTrend(history, 'reliability_score');
}

/** The LIQUIDITY-score trend over the stored series (can-you-transact direction). */
export function deriveLiquidityTrend(history) {
  return scoreTrend(history, 'liquidity_score');
}

/** Legacy single-confidence trend (collapsed worst score). Kept for back-compat with pre-0010 rows
 *  whose only confidence column is confidence_score. New surfaces use the reliability/liquidity
 *  trends above. */
export function deriveConfidenceTrend(history) {
  return scoreTrend(history, 'confidence_score');
}

/**
 * v1 ITEM 1: the net change in the HEADLINE value over the last `days` (today vs the row nearest
 * `days` ago) — drives the narrative's "down/up $X over the past month / this week". Null when
 * there are <2 usable points or today's headline is null. The caller gates by days_have so a
 * too-short window isn't mislabelled "past month".
 */
export function headlineChange(history, days) {
  const rows = stripResolutionRows(ordered(history)); // REFINEMENT 1: never narrate the resolution as a move
  const pts = rows.map((r) => ({ x: r._x, y: headlineValue(r) })).filter((p) => p.y != null);
  if (pts.length < 2) return null;
  const today = pts[pts.length - 1];
  const targetX = today.x - days;
  const prior = pts.slice(0, -1).reduce((best, p) => (best == null || Math.abs(p.x - targetX) < Math.abs(best.x - targetX) ? p : best), null);
  return prior ? today.y - prior.y : null;
}

/**
 * Dispersion = how the 50% band (IQR width) has moved over ~30 days. Only meaningful for
 * survival/bucket_pmf (binary/touch have no settlement distribution → not_applicable).
 * Returns collecting below the minimum; otherwise { status:'ok', direction:'converging'
 * |'diverging'|'stable', current_width, width_30d_ago, change_pct, days_have }.
 */
export function deriveDispersion(history) {
  // REFINEMENT 1 (review P2): a settled ladder's transition row carries a degenerate point-mass
  // IQR — left in, the settlement step reads as a spurious 'converging' narrative on a resolved
  // market. The band NARRATION must come from traded days only.
  const rows = stripResolutionRows(ordered(history));
  const kind = rows.length ? rows[rows.length - 1].kind : null;
  // Binary/touch/categorical have no settlement distribution → no IQR-based dispersion.
  const mode = headlineMode(kind);
  if (mode != null && mode !== 'median') return { status: 'not_applicable', kind };
  const pts = rows.map((r) => ({ x: r._x, w: iqrWidth(r.record) })).filter((p) => p.w != null);
  if (pts.length < MIN_DISPERSION_DAYS) {
    return { status: 'collecting', days_have: pts.length, days_needed: MIN_DISPERSION_DAYS };
  }
  const last = pts[pts.length - 1];
  const targetX = last.x - MIN_DISPERSION_DAYS;
  const baseline = pts.reduce((best, p) => (Math.abs(p.x - targetX) < Math.abs(best.x - targetX) ? p : best), pts[0]);
  const change_pct = baseline.w !== 0 ? (last.w - baseline.w) / baseline.w : 0;
  const direction = change_pct < -DISPERSION_DEADBAND ? 'converging' : change_pct > DISPERSION_DEADBAND ? 'diverging' : 'stable';
  return { status: 'ok', direction, current_width: last.w, width_30d_ago: baseline.w, change_pct, days_have: pts.length };
}

/**
 * Per-threshold P(>X) change at the 1d / 7d / 30d horizons (today vs the row exactly that
 * many days earlier). A horizon with no matching day is null — never fabricated. Returns
 * [{ threshold, d1, d7, d30 }] for the requested thresholds (ladder/bucket markets only).
 */
export function deriveDeltas(history, thresholds) {
  // REFINEMENT 1 (review P2): the transition row's settled 0/1 rungs would otherwise flow into the
  // Δ columns (LadderThresholdTable) as a huge "1-day move" that was settlement, not trading.
  const rows = stripResolutionRows(ordered(history));
  if (rows.length === 0) return (thresholds ?? []).map((t) => ({ threshold: t, d1: null, d7: null, d30: null }));
  const byDay = new Map(rows.map((r) => [r._x, r]));
  const today = rows[rows.length - 1];
  const todayX = today._x;
  const at = (row, t) => (row ? ladderProbAt(row.record, t) : null);
  const delta = (t, h) => {
    const now = at(today, t),
      then = at(byDay.get(todayX - h), t);
    return now != null && then != null ? now - then : null;
  };
  return (thresholds ?? []).map((t) => ({ threshold: t, d1: delta(t, 1), d7: delta(t, 7), d30: delta(t, 30) }));
}

const LEG_HORIZONS = [7, 30];
const LEG_MATCH_SLACK_DAYS = 2; // the "then" row may sit up to 2 days before the horizon day, never more

/**
 * R12: per-leg change in ADJUSTED probability over 7d and 30d for a deadline_cdf market, each leg matched by its
 * deadline (labels can be reworded; the date is the leg). Reads only the latest unbroken run of deadline_cdf rows
 * (earlier categorical rows carry raw prices, which never feed movement) without the resolution row. Per horizon:
 * { status:'collecting', days_have, days_needed } until the run spans the horizon (D16), else
 * { status:'ok', by_deadline: { [deadline]: change | null } } — null when either day lacks an adjusted value
 * or no row sits within LEG_MATCH_SLACK_DAYS before the horizon day (never a fabricated 0, never a longer window).
 */
export function deriveLegMovement(history) {
  const rows = stripResolutionRows(ordered(history));
  let start = rows.length;
  while (start > 0 && rows[start - 1].kind === 'deadline_cdf') start--;
  const seg = rows.slice(start);
  const legsAt = (r) =>
    new Map(
      (r?.record?.snapshot?.derived?.legs ?? [])
        .filter((l) => l?.deadline != null)
        .map((l) => [String(l.deadline), Number.isFinite(l.adjusted_probability) ? l.adjusted_probability : null]),
    );
  const out = {};
  for (const h of LEG_HORIZONS) {
    if (seg.length === 0) {
      out[`d${h}`] = { status: 'collecting', days_have: 0, days_needed: h };
      continue;
    }
    const today = seg[seg.length - 1];
    const target = today._x - h;
    if (seg[0]._x > target) {
      out[`d${h}`] = { status: 'collecting', days_have: today._x - seg[0]._x, days_needed: h };
      continue;
    }
    const then = seg.filter((r) => r._x <= target && r._x >= target - LEG_MATCH_SLACK_DAYS).pop() ?? null;
    const now = legsAt(today);
    const prev = then ? legsAt(then) : new Map();
    const by_deadline = {};
    for (const [dl, v] of now) {
      const p = prev.get(dl);
      by_deadline[dl] = v != null && p != null ? v - p : null;
    }
    out[`d${h}`] = { status: 'ok', by_deadline };
  }
  return out;
}

/**
 * The biggest probability moves over the last `days`. For survival/bucket markets: the top-3
 * thresholds by |ΔP(>X)| → { kind:'ladder', movers:[{threshold,start,end,change,direction}] }.
 * For binary: the net YES-probability swing → { kind:'binary', start, end, change, direction }.
 * For touch: the range-midpoint shift. Categorical is filled in Phase 1b.
 */
export function deriveBiggestMoves(history, days = 30) {
  const rows = stripResolutionRows(ordered(history)); // REFINEMENT 1: never narrate the resolution as a move
  if (rows.length < 2) return { kind: rows[0]?.kind ?? null, movers: [], period: `${days}d` };
  const today = rows[rows.length - 1];
  const targetX = today._x - days;
  const start = rows.reduce((best, r) => (Math.abs(r._x - targetX) < Math.abs(best._x - targetX) ? r : best), rows[0]);
  const dir = (c) => (c > 0 ? 'up' : c < 0 ? 'down' : 'flat');

  if (today.kind === 'binary') {
    const s = start.probability ?? null,
      e = today.probability ?? null;
    const change = s != null && e != null ? e - s : null;
    return { kind: 'binary', start: s, end: e, change, direction: change == null ? 'flat' : dir(change), period: `${days}d` };
  }
  if (today.kind === 'directional_touch') {
    const s = headlineValue(start),
      e = headlineValue(today);
    const change = s != null && e != null ? e - s : null;
    return { kind: 'directional_touch', start: s, end: e, change, direction: change == null ? 'flat' : dir(change), period: `${days}d` };
  }

  const thresholds = (today.record?.snapshot?.derived?.markets ?? []).map((m) => m.threshold);
  const movers = thresholds
    .map((t) => {
      const s = ladderProbAt(start.record, t),
        e = ladderProbAt(today.record, t);
      const change = s != null && e != null ? e - s : null;
      return { threshold: t, start: s, end: e, change, direction: change == null ? 'flat' : dir(change) };
    })
    .filter((m) => m.change != null)
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
    .slice(0, 3);
  return { kind: 'ladder', movers, period: `${days}d` };
}

// The chart series (deriveChartSeries / deriveCategoricalSeries / deriveTouchSeries) live in ./series.js.
export { deriveChartSeries, deriveCategoricalSeries, deriveTouchSeries } from './series.js';
