// lib/detail-data.mjs — the market detail page's DATA ASSEMBLY (PR 3.6, CQ P2-6), moved out of
// components/zones/MarketDetailView.tsx (DetailData), which now only renders what this returns.
//
// One market: the authoritative probed serve (serveMarket, the same DEPS as /api/market), the stored daily
// history (lean read) and every derivation the cards display (core/history/derive.js), the backfill kick for a
// never-backfilled market, the deadline order-break edge lookup, and the viewer's watchlist membership. Every
// dependency is INJECTED (lib/detail-deps.ts wires the real ones), so this module is testable without a DB, a
// request scope or Next; it imports only pure modules.
//
// Degradation is unchanged from the component it replaces: a serve failure is an error result (a >= 500 or
// message-less failure is logged under a ref, never printed); a history READ failure is NOT "no history yet" (CQ
// P1-4: readError, no "Collecting", no backfill kick); a membership or edge-lookup failure degrades to no control
// / plain text, never a broken page.
import { safeError } from './safe-error.mjs';
import {
  deriveLegMovement,
  headlineValue,
  deadlineCdfSegment,
  deriveVelocity,
  deriveDispersion,
  deriveDeltas,
  deriveBiggestMoves,
  deriveChartSeries,
  deriveTouchSeries,
  deriveCategoricalSeries,
  headlineChange,
  latestSnapshotWindow,
  deriveReliabilityTrend,
} from '../core/history/derive.js';
import { synthesizeSignals } from './narrative-format.mjs';

const HISTORY_DAYS = 365; // the chart's 90D/ALL toggle shows the FULL backfilled series (a backfill can write 180+ days)

/** The history/chart family of a served record's derived.kind ('ladder' covers survival and bucket). */
export function chartKindOf(record) {
  const dk = record?.snapshot?.derived?.kind;
  return dk === 'binary' || dk === 'categorical' || dk === 'deadline_cdf' || dk === 'directional_touch' ? dk : 'ladder';
}

/**
 * The viewer's watchlist membership of `id` from the RLS-scoped visible rows, plus the React key that remounts
 * AddToWatchlist when the server-side membership changes (its optimistic useState does not re-read `initial`).
 * @param {string} id @param {Array<{market_id: string, scope: string, org_id: string | null}>} visible
 */
export function membershipOf(id, visible) {
  const mine = (visible ?? []).filter((v) => v.market_id === id);
  const membership = {
    personal: mine.some((v) => v.scope === 'personal'),
    orgIds: [...new Set(mine.filter((v) => v.scope === 'org' && v.org_id).map((v) => v.org_id))],
  };
  const key = `${id}|${membership.personal ? 'p' : '-'}|${[...membership.orgIds].sort().join(',')}`;
  return { membership, key };
}

/**
 * Everything the history cards need, from the lean rows. Pure.
 * @param {any[]} rows lean history rows (lib/history-store.mjs readHistoryLean)
 * @param {any} record the served record
 * @param {{ backfillStatus?: string | null, readError?: boolean }} [o]
 */
export function buildHistory(rows, record, { backfillStatus = null, readError = false } = {}) {
  const chartKind = chartKindOf(record);
  const derived = record?.snapshot?.derived ?? {};
  const hist = {
    velocity: deriveVelocity(rows),
    dispersion: deriveDispersion(rows),
    // deadline_cdf: only the trailing comparable run (no survival $ rows, no flip onto another leg) — F1/F2.
    points: deadlineCdfSegment(rows)
      .map((r) => ({ date: r.snapshot_date, value: headlineValue(r) }))
      .filter((p) => p.value != null),
    kind: chartKind,
    // Multi-line chart series built server-side; only {date,value}[] per line ships to the client. Ladders: per-threshold
    // P(>X) + median/mean + the IQR band. Touch: P(touch) lines. Categorical: top-4 outcomes. Binary: null → single line.
    series:
      chartKind === 'directional_touch'
        ? deriveTouchSeries(rows, { unit: derived.unit ?? derived.implied_range?.unit ?? '' })
        : chartKind === 'categorical'
          ? deriveCategoricalSeries(rows)
          : chartKind === 'deadline_cdf'
            ? null // the headline line (chance by the last date); per-date movement is shown on the bars
            : deriveChartSeries(rows),
    snapshotWindow: latestSnapshotWindow(rows),
    backfillStatus,
    readError,
    synthesis: null,
  };
  // the closing cross-signal synthesis sentence; null when signals agree / history < 7d
  hist.synthesis = synthesizeSignals({
    velocity: hist.velocity,
    dispersion: hist.dispersion,
    confidenceTrend: deriveReliabilityTrend(rows),
    currentConfidence: derived.confidence?.reliability?.tier ?? null,
    kind: chartKind,
  });
  return hist;
}

/** History-derived narrative pieces: the 30d sentence needs a near-full month; the band direction needs dispersion. */
export function narrativeBitsOf(rows, hist) {
  const daysHave = hist.velocity?.days_have ?? 0;
  return {
    change7: daysHave >= 7 ? headlineChange(rows, 7) : null,
    change30: daysHave >= 28 ? headlineChange(rows, 30) : null,
    bandDirection:
      hist.dispersion?.status === 'ok'
        ? hist.dispersion.direction === 'converging'
          ? 'narrowing'
          : hist.dispersion.direction === 'diverging'
            ? 'widening'
            : 'steady'
        : null,
  };
}

/**
 * Assemble the detail page for one market.
 * @param {string} id
 * @param {{
 *   serve: (id: string) => Promise<{ status: number, body: any }>,
 *   readHistoryLean: (id: string, days: number, kind: string) => Promise<any[]>,
 *   readBackfillStatus: (id: string) => Promise<string | null>,
 *   needsBackfill: (status: string | null) => boolean,
 *   scheduleBackfill: (id: string) => void,
 *   readDeadlineEdgesForEvent: (id: string) => Promise<{ id: string, legIds: string[] }[]>,
 *   readWatch: () => Promise<{ orgs: { id: string, name: string }[], visible: any[] }>,
 *   log?: { error: (...a: unknown[]) => void },
 * }} deps
 */
export async function loadDetailData(id, deps) {
  const log = deps.log ?? console;
  const { status, body } = await deps.serve(id);
  if (status !== 200 || !body?.record) {
    // 4xx bodies are caller-safe copy written by serveMarket/compute; a server or upstream failure (>= 500) is logged
    // under a ref and never printed (raw DB / upstream text).
    if (status >= 500 || !body?.error) {
      const { ref } = safeError(new Error(body?.error ?? `status ${status} without a record`), `market detail ${id}`);
      return { ok: false, status, errorRef: ref };
    }
    return { ok: false, status, message: body.error };
  }
  const record = body.record;
  const chartKind = chartKindOf(record);
  let rows = [];
  let readError = false;
  try {
    rows = await deps.readHistoryLean(id, HISTORY_DAYS, chartKind);
  } catch (e) {
    log.error(`[detail] history read failed for ${id}:`, e);
    readError = true;
  }
  let backfillStatus = null;
  try {
    backfillStatus = await deps.readBackfillStatus(id);
  } catch (e) {
    log.error(`[detail] backfill-status read failed for ${id}:`, e);
    readError = true;
  }
  // BROWSE HISTORY: any viewed market that was never backfilled (or failed) kicks the same fire-and-forget trigger
  // addMarket uses; done/pending is a no-op; a read failure never kicks (a DB outage must not fire one per view).
  if (!readError && deps.needsBackfill(backfillStatus)) deps.scheduleBackfill(id);

  const hist = buildHistory(rows, record, { backfillStatus, readError });
  // Ladder Δ columns + biggest movers (thresholds from the served record, so rows align 1:1 with the table).
  const thresholds = (record?.snapshot?.derived?.markets ?? []).map((m) => m.threshold);
  const deltas = deriveDeltas(rows, thresholds);
  const movers = deriveBiggestMoves(rows, 30);
  // deadline_cdf (R12): per-date 7d/30d movement; order breaks link to a current deadline edge of this event.
  let legMovement = null;
  let timingEdges = [];
  if (chartKind === 'deadline_cdf') {
    legMovement = readError ? null : deriveLegMovement(rows); // no "collecting" for a failed read
    if ((record?.snapshot?.derived?.order_breaks ?? []).length > 0) {
      try {
        timingEdges = await deps.readDeadlineEdgesForEvent(id);
      } catch (e) {
        log.error('[detail] deadline edge lookup failed:', e);
        timingEdges = [];
      }
    }
  }
  let watch = null;
  try {
    const { orgs, visible } = await deps.readWatch();
    watch = { orgs, ...membershipOf(id, visible) };
  } catch (e) {
    log.error('[detail] add-to-watchlist membership read failed:', e);
  }
  return { ok: true, record, envelope: body, hist, deltas, movers, narrativeBits: narrativeBitsOf(rows, hist), legMovement, timingEdges, watch };
}
