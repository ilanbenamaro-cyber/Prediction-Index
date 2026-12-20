// lib/history-store.mjs — the per-market history I/O layer (SERVER-ONLY; PR 3.6 split it from lib/market-history.mjs).
//
// Why this exists: the multi-market product computes on demand and caches ONE snapshot,
// so every trend/velocity/dispersion card was empty (the v1 SpaceX tracker showed all of
// them from a stored daily series). This module is the foundational unlock: a daily cron
// (app/api/snapshot) writes one row per watched market per UTC day into market_history;
// the detail view reads the series back and derives the analytics the cards display.
//
// This file is the SERVER-ONLY I/O half (allWatchedMarketIds, writeHistory, readHistory, backfill status, the cron
// ledger) plus the pure row builders it writes and reads (buildHistoryRow, leanHistoryRow, leanSelect). It uses the
// SERVICE-ROLE client (lib/db/service.mjs) and must NEVER be imported into client code. market_history is RLS
// deny-all (migration 0006, mirroring market_snapshots): the service role is the only reader, so readHistory is
// bounded to a single caller-supplied market_id — the same per-market trust level as /api/market.
//
// The PURE derive half (linregSlope, headlineValue, deriveVelocity/Dispersion/Deltas/BiggestMoves, the chart series)
// lives in core/history/derive.js + series.js (D3). lib/market-history.mjs re-exports both halves for one release.

import { serviceClient } from './db/service.mjs';
import { collapseConfidenceTier } from '../core/confidence.js';
import { shapeByKind } from '../core/shapes/index.js';
import { collapseDaily } from '../core/history/derive.js';

// ── server-only I/O ─────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
const db = () => serviceClient('history-store'); // the one service-role client (lib/db/service.mjs)

/** The fine market shape stored on a history row, derived from the record's derived block.
 *  (markets.kind collapses survival+bucket to 'threshold_ladder'; history keeps them apart.) */
function fineKind(record) {
  const d = record?.snapshot?.derived ?? {};
  if (shapeByKind(d.kind)?.stampsDerivedKind) return d.kind; // binary | categorical | deadline_cdf | directional_touch
  return d.market_shape ?? 'survival';
}

/** Every market_id on ANY user's watchlist (personal ∪ org), deduped. Service-role read
 *  of the base tables — this is the set the daily snapshot job covers. */
export async function allWatchedMarketIds() {
  const [pw, ow] = await Promise.all([db().from('personal_watchlist').select('market_id'), db().from('org_watchlist').select('market_id')]);
  if (pw.error) throw new Error(`market-history watched (personal): ${pw.error.message}`);
  if (ow.error) throw new Error(`market-history watched (org): ${ow.error.message}`);
  const ids = new Set([...(pw.data ?? []), ...(ow.data ?? [])].map((r) => r.market_id));
  return [...ids];
}

/** The stored history-row columns from a validated record, for a given UTC date + hour + provenance
 *  (`source` is 'cron' for the daily live capture, 'backfill' for a reconstructed row). `snapshotHour`
 *  is the UTC hour of the cron run (Increment 2: 18 = US peak, 2 = off-peak); 0 for a backfilled day. */
export function buildHistoryRow(marketId, record, snapshotDate, source, snapshotHour = 0) {
  const d = record?.snapshot?.derived ?? {};
  // deadline_cdf: the headline is the adjusted chance at the LAST curve leg that has one (never a raw price).
  const curve = shapeByKind(d.kind)?.headline === 'curve';
  const lastCurveLeg = curve ? ([...(d.legs ?? [])].reverse().find((l) => l.adjusted_probability != null) ?? null) : null;
  return {
    market_id: marketId,
    snapshot_date: snapshotDate,
    snapshot_hour: snapshotHour,
    source,
    kind: fineKind(record),
    implied_median: d.implied_median ?? null,
    implied_mean: d.implied_mean ?? null,
    // Two-dimension confidence (0010): reliability (trustworthy number) + liquidity (can transact),
    // each with its own tier+score. The legacy confidence_* columns stay populated with the collapsed
    // worst tier/score for back-compat; the split-trend cards read the new columns.
    reliability_tier: d.confidence?.reliability?.tier ?? null,
    reliability_score: d.confidence?.reliability?.score ?? null,
    liquidity_tier: d.confidence?.liquidity?.tier ?? null,
    liquidity_score: d.confidence?.liquidity?.score ?? null,
    confidence_tier: collapseConfidenceTier(d.confidence),
    confidence_score: d.confidence ? Math.min(d.confidence.reliability?.score ?? 1, d.confidence.liquidity?.score ?? 1) : null,
    probability: d.probability ?? null,
    touch_range_lo: d.implied_range?.low ?? null,
    touch_range_hi: d.implied_range?.high ?? null,
    // Guarded categorical records (5.6 exclusivity guard) suppress dominant_* — for a
    // NESTED board the honest headline series is the longest-horizon RAW probability
    // (exclusivity.headline); F2/F3 boards have no headline number at all.
    dominant_outcome: curve ? (lastCurveLeg?.label ?? null) : (d.dominant_outcome ?? d.exclusivity?.headline?.label ?? null),
    dominant_prob: curve ? (lastCurveLeg?.adjusted_probability ?? null) : (d.dominant_prob ?? d.exclusivity?.headline?.raw_probability ?? null),
    record,
    raw_sha256: record?.snapshot?.source?.raw_sha256 ?? null,
  };
}

/** Upsert today's (UTC) history row for a market from a validated record. Idempotent on
 *  (market_id, snapshot_date, snapshot_hour) — a same-hour retry overwrites, but the 02:00 and
 *  18:00 cron runs (Increment 2) coexist as two rows for the day. `snapshotHour` defaults to the
 *  current UTC hour; the cron passes its run hour so date+hour are consistent. source='cron'.
 *  @param {string} marketId
 *  @param {object} record
 *  @param {number|null} [snapshotHour]
 */
export async function writeHistory(marketId, record, snapshotHour = null) {
  const now = new Date();
  const hour = snapshotHour != null ? snapshotHour : now.getUTCHours();
  const row = buildHistoryRow(marketId, record, now.toISOString().slice(0, 10), 'cron', hour);
  const { error } = await db().from('market_history').upsert(row, { onConflict: 'market_id,snapshot_date,snapshot_hour' });
  if (error) throw new Error(`market-history write: ${error.message}`);
  return row;
}

/** Upsert the ONE final history row for a resolved-transition (fix/resolved-transition-settled-truth):
 *  a resolved market used to just vanish from the cache write path (the silent no-op bug) and NEVER
 *  got a final history point either — the series' last row stayed whatever the last live/cron
 *  capture happened to be. Called by serveMarket exactly once, right after a RESOLVED-with-prior
 *  compute persists. Thin wrapper over the same upsert writeHistory uses, source='transition' (see
 *  collapseDaily's precedence — transition beats cron/backfill for the day) at the CURRENT UTC hour
 *  (a resolution can land at any time, not just cron hours).
 *  @param {string} marketId
 *  @param {object} record the just-persisted settled (or degraded-frozen) record
 *  @param {number|null} [snapshotHour] defaults to the current UTC hour */
export async function writeTransitionHistory(marketId, record, snapshotHour = null) {
  const now = new Date();
  const hour = snapshotHour != null ? snapshotHour : now.getUTCHours();
  const row = buildHistoryRow(marketId, record, now.toISOString().slice(0, 10), 'transition', hour);
  const { error } = await db().from('market_history').upsert(row, { onConflict: 'market_id,snapshot_date,snapshot_hour' });
  if (error) throw new Error(`market-history transition write: ${error.message}`);
  return row;
}

/** Insert ONE backfilled history row for a past UTC date at snapshot_hour 0 (a reconstructed day has
 *  no intraday time). PRECEDENCE: a plain INSERT whose unique-key conflict is a no-op (returns false)
 *  — so a prior backfill of the same day isn't duplicated; and since a real cron row lands at hour
 *  2/18 (≠ 0), a backfilled hour-0 row coexists with it, and the read-time collapse (ordered) prefers
 *  the nearer-US-peak cron capture. Returns true when the row was newly inserted. */
export async function writeBackfillRow(marketId, snapshotDate, record) {
  const row = buildHistoryRow(marketId, record, snapshotDate, 'backfill', 0);
  const { error } = await db().from('market_history').insert(row);
  if (error) {
    if (error.code === '23505') return false; // (market_id, snapshot_date, 0) exists → prior backfill wins
    throw new Error(`market-history backfill write: ${error.message}`);
  }
  return true;
}

/** Record a market's backfill progress (status pending|done|failed; `through` = the earliest
 *  UTC date a row was written, for the cron retry + the UI "backfilling history" signal). */
export async function setBackfillStatus(marketId, status, through = null) {
  const patch = { backfill_status: status, updated_at: new Date().toISOString() };
  if (through != null) patch.backfilled_through = through;
  const { error } = await db().from('markets').update(patch).eq('id', marketId);
  if (error) throw new Error(`market-history backfill status: ${error.message}`);
}

/** Read one market's backfill status ('pending'|'done'|'failed'|null). Drives the detail-view
 *  "Backfilling history…" signal — a freshly-added market (null/'pending') shows that instead of
 *  the bare "Collecting" state until the reconstruction completes. Returns null if the row is
 *  missing (never throws for a not-found — the caller degrades to the neutral collecting state). */
export async function readBackfillStatus(marketId) {
  const { data, error } = await db().from('markets').select('backfill_status').eq('id', marketId).maybeSingle();
  if (error) throw new Error(`market-history read-backfill-status: ${error.message}`);
  return data?.backfill_status ?? null;
}

/** A market's backfill is INCOMPLETE when its status is null (never triggered — e.g. added
 *  before CRON_SECRET was set, or a trigger that never reached the route) or 'failed'. The daily
 *  cron retries these so a missed add-time backfill self-heals. ('done'/'pending' are left alone.)
 *  'no_history' is DELIBERATELY excluded from retry — it means every leg answered and none has
 *  history (never-traded tokens, or a board past CLOB's retention horizon), which is a terminal
 *  outcome, not a failure; retrying it would loop forever for no gain. Only null|'failed' retry —
 *  this is by construction, not an oversight. */
export function needsBackfill(status) {
  return status == null || status === 'failed';
}

/** Of `ids`, the market_ids whose backfill is incomplete (needsBackfill) — the cron's retry set. */
export async function marketsNeedingBackfill(ids) {
  if (!ids || ids.length === 0) return [];
  const { data, error } = await db().from('markets').select('id, backfill_status').in('id', ids);
  if (error) throw new Error(`market-history needing-backfill: ${error.message}`);
  return (data ?? []).filter((m) => needsBackfill(m.backfill_status)).map((m) => m.id);
}

/** Insert the START row of a cron_runs ledger entry (migration 0016, INC 7 soft-budget ledger:
 *  fix/cron-batch-ledger). Landed BEFORE any market is served — a Vercel hard kill mid-batch (no
 *  graceful-shutdown hook, doc-confirmed) still leaves a queryable trace instead of nothing.
 *  Totals are zeroed here; the real counts land via updateCronRunFinal. status='started' — a row
 *  that never advances past this is the signature of a hard kill (see updateCronRunFinal).
 *  @param {{started_at:string, run_date:string, snapshot_hour:number}} row
 *  @returns {Promise<number>} the inserted row's id, to pass to updateCronRunFinal */
export async function insertCronRunStart({ started_at, run_date, snapshot_hour }) {
  const { data, error } = await db()
    .from('cron_runs')
    .insert({
      started_at,
      run_date,
      snapshot_hour,
      status: 'started',
      total: 0,
      skipped_already: 0,
      skipped_resolved: 0,
      success: 0,
      failed: 0,
      failures: [],
      backfill_retried: [],
    })
    .select('id')
    .single();
  if (error) throw new Error(`market-history cron_runs start: ${error.message}`);
  return data.id;
}

/** Patch a cron_runs ledger row (migration 0016) with its final counts, status, and completed_at.
 *  Caller (lib/cron-batch.mjs runSnapshotBatch) treats a failure here as NON-FATAL but LOUD: the
 *  run's actual work already happened, so this function throwing must never lose the summary —
 *  the caller wraps this in try/catch and logs loud on failure rather than swallowing it quietly.
 *  @param {number} ledgerId
 *  @param {{total:number, skipped_already:number, skipped_resolved:number, success:number,
 *    failed:number, failures:Array, backfill_retried:Array, status:'completed'|'truncated',
 *    completed_at:string}} patch */
export async function updateCronRunFinal(ledgerId, patch) {
  const { error } = await db().from('cron_runs').update(patch).eq('id', ledgerId);
  if (error) throw new Error(`market-history cron_runs final update: ${error.message}`);
}

/** Of `ids`, the market_ids that ALREADY have a history row on `date` ('YYYY-MM-DD') at `hour`.
 *  The cron's dedup guard: skip markets already snapshotted in THIS hour-slot — so the 18:00 run
 *  does NOT skip what the 02:00 run wrote (Increment 2), but an idempotent re-run of the same slot does. */
export async function marketsSnapshottedOn(date, hour, ids) {
  if (!ids || ids.length === 0) return new Set();
  const { data, error } = await db().from('market_history').select('market_id').eq('snapshot_date', date).eq('snapshot_hour', hour).in('market_id', ids);
  if (error) throw new Error(`market-history dedup: ${error.message}`);
  return new Set((data ?? []).map((r) => r.market_id));
}

/** PURE: reshape a lean projection row (record sub-paths pulled out of the JSONB server-side)
 *  back into the readHistory row shape, so every derive fn (ladderProbAt/iqrWidth/deriveChartSeries)
 *  consumes it unchanged. `markets`/`iqr` always reconstruct (the ladder defaults every derive fn
 *  expects); the shape-specific paths (`outcomes`, `high_series`, `low_series`) attach only when
 *  the projection carried them. Exported for the full≡lean equivalence tests.
 *  @param {object} raw one PostgREST row: scalar columns + optional {markets,iqr,outcomes,high_series,low_series}
 *  @returns {object} the readHistory-shaped row */
export function leanHistoryRow(raw) {
  const { markets, iqr, outcomes, high_series, low_series, exclusivity, legs, ...cols } = raw ?? {};
  const derived = { markets: markets ?? [], iqr: iqr ?? null };
  // deadline_cdf: PostgREST cannot pick keys inside array elements, so the whole legs array crosses the wire
  // (small: one object per date); only label/deadline/adjusted_probability are kept — R12 movement reads nothing else.
  if (Array.isArray(legs)) {
    derived.legs = legs.map((l) => ({
      label: l?.label,
      deadline: l?.deadline,
      ...(l?.adjusted_probability != null ? { adjusted_probability: l.adjusted_probability } : {}),
    }));
  }
  if (outcomes != null) derived.outcomes = outcomes;
  if (high_series != null) derived.high_series = high_series;
  if (low_series != null) derived.low_series = low_series;
  // exclusivity (5.6 guard) is stored ONLY on guarded rows — absent means exclusive, the same
  // convention the full read carries; exclusivityMode's `?? 'exclusive'` default is CORRECT here,
  // not a mask. Must be destructured above: left in `raw` it would leak into `...cols` as a stray
  // top-level field where exclusivityMode (which reads record.snapshot.derived.exclusivity) can't see it.
  if (exclusivity != null) derived.exclusivity = exclusivity;
  return { ...cols, record: { snapshot: { derived } } };
}

// The scalar columns every lean read projects, and the per-shape record sub-paths layered on top.
// Each shape gets ONLY the JSONB paths its chart/derivations consume — never the full `record`
// (that's the 1.6MB-per-365-rows problem this read exists to avoid).
// `source` ('cron'|'backfill'|'transition') is a scalar column every derivation needs to project —
// collapseDaily's precedence reads it, and stripResolutionRows (REFINEMENT 1) filters narration
// derivations on it. Without it here, every lean-read consumer would see `source: undefined` and
// silently treat a resolution row as a normal capture.
const LEAN_BASE_COLS =
  'snapshot_date, snapshot_hour, source, kind, implied_median, implied_mean, confidence_tier, confidence_score, reliability_tier, reliability_score, liquidity_tier, liquidity_score, probability, touch_range_lo, touch_range_hi, dominant_outcome, dominant_prob, raw_sha256';
const LEAN_SHAPE_PATHS = {
  ladder: 'markets:record->snapshot->derived->markets, iqr:record->snapshot->derived->iqr', // Δ/movers/chart lines + dispersion
  directional_touch: 'high_series:record->snapshot->derived->high_series, low_series:record->snapshot->derived->low_series', // P(touch) chart lines
  // per-outcome chart lines + exclusivity (5.6 guard: {verdict, basis} whole block — anti-recurrence,
  // and the monitor's S3 wants basis.filtered_sum later) so latestModeSegment can trim on this path too
  categorical: 'outcomes:record->snapshot->derived->outcomes, exclusivity:record->snapshot->derived->exclusivity',
  binary: null, // the probability scalar column is the whole series
  // R12 per-leg movement: legs only (leanHistoryRow trims each to label/deadline/adjusted_probability)
  // + exclusivity, so the nested-deadline categorical rows before the flip can join the series (deadlineCdfSegment)
  deadline_cdf: 'legs:record->snapshot->derived->legs, exclusivity:record->snapshot->derived->exclusivity',
};

/** PURE: the PostgREST select list of a lean read for `shape` (unknown shapes read as ladder). */
export function leanSelect(shape) {
  const paths = shape in LEAN_SHAPE_PATHS ? LEAN_SHAPE_PATHS[shape] : LEAN_SHAPE_PATHS.ladder;
  return paths ? `${LEAN_BASE_COLS}, ${paths}` : LEAN_BASE_COLS;
}

/**
 * Read the last `days` of history for ONE market as a LEAN projection: the promoted scalar
 * columns plus ONLY the record sub-paths that market SHAPE's display derivations consume —
 * ladder: derived.markets (Δ / movers / chart lines) + derived.iqr (dispersion/band);
 * directional_touch: derived.high_series/low_series (P(touch) chart lines);
 * categorical: derived.outcomes (per-outcome chart lines); binary: scalar columns only.
 * The projection happens SERVER-SIDE in Postgres (PostgREST `record->…` selection), so the
 * raw_inputs/narrative/analytics bulk of up to 365 record JSONBs (~80% of the payload; measured
 * 1.6MB → 323KB, p50 287ms → 75ms on a 180-day ladder) never crosses the wire. EFFICIENCY ≠ DATA
 * REDUCTION: every field any surface displays still flows — this only stops fetching what nothing
 * reads. readHistory (below) keeps the FULL record contract — verify-history re-hashes stored
 * raw_inputs from it (provenance), so its shape is load-bearing; use THIS one for display reads.
 * Rows come back COLLAPSED to one per UTC date (collapseDaily — Bug 2).
 * @param {string} marketId
 * @param {number} [days]
 * @param {'ladder'|'binary'|'categorical'|'directional_touch'|'deadline_cdf'} [shape] the served record's chart kind
 */
export async function readHistoryLean(marketId, days = 90, shape = 'ladder') {
  const cutoff = new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);
  const { data, error } = await db()
    .from('market_history')
    .select(leanSelect(shape))
    .eq('market_id', marketId)
    .gte('snapshot_date', cutoff)
    .order('snapshot_date', { ascending: true })
    .order('snapshot_hour', { ascending: true });
  if (error) throw new Error(`market-history lean read: ${error.message}`);
  // ONE row per UTC date (Bug 2): a date can carry an hour-0 backfill row plus cron rows; without
  // this collapse the chart rendered duplicate dots at the same x. The derive fns collapse
  // internally already (ordered), so this is idempotent for them — it fixes the direct consumers
  // (hist.points in MarketDetailView). readHistory (provenance contract) stays uncollapsed.
  return collapseDaily((data ?? []).map(leanHistoryRow));
}

/** Read the last `days` of history for ONE market, ascending by snapshot_date. Bounded to a
 *  single caller-supplied id (same per-market trust as /api/market; RLS is deny-all).
 *  FULL record contract — the provenance gate (verify-history) re-hashes raw_inputs from these
 *  rows. Display reads should use readHistoryLean above. */
export async function readHistory(marketId, days = 90) {
  const cutoff = new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);
  const { data, error } = await db()
    .from('market_history')
    .select(
      'snapshot_date, snapshot_hour, source, kind, implied_median, implied_mean, confidence_tier, confidence_score, reliability_tier, reliability_score, liquidity_tier, liquidity_score, probability, touch_range_lo, touch_range_hi, dominant_outcome, dominant_prob, record, raw_sha256',
    )
    .eq('market_id', marketId)
    .gte('snapshot_date', cutoff)
    .order('snapshot_date', { ascending: true })
    .order('snapshot_hour', { ascending: true });
  if (error) throw new Error(`market-history read: ${error.message}`);
  return data ?? [];
}
