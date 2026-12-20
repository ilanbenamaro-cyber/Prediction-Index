// lib/calibration-refresh-run.mjs — resolved history -> samples + ledger -> bins. Pure of I/O (deps injected).
// Used by the daily cron (/api/calibration-refresh) and the operator backfill (scripts/ops/calibration-backfill.mjs).
//
// deps = { ingest: { walkResolvedMarkets, getPriceHistory },
//          store: { filterUnprocessed, upsertSamples, recordMarkets, readAggregates, readCounts, writeBins,
//                   readAggregatesV2?, readLatestBins?, writeBinFlips? }, log }
// Bins (calibration v2, PR 4.1): readAggregatesV2 (0032 RPC) -> statusPlan(latest stored bins, now) -> buildBinsV2;
// flips (review / baseline builds) are written BEFORE the bins row, idempotently, so a retry never loses one.
// readAggregatesV2 missing or returning null (0032 not applied) -> LOUD log and the v1 build exactly as before
// (v1 RPC, frozen config-v1.json knobs): the deploy order is free.
// readCounts() -> { samples, marketsWithSamples, source } (lib/calibration-store.mjs readCalibrationCounts: the 0023
// RPC, with a loud fallback to the old exact counts when the RPC is missing).
// Dry run: pass `sink` = { has(id), write({samples, ledger}), samples() } and NO store writes happen.
//
// Fail loud (D20): per-market history errors are counted and NOT recorded (retried next run); more than 5% of
// >= 50 fetches failing aborts the run without rebuilding bins (a rate-limited run must not look complete).
// The ledger is written AFTER that batch's samples, so a crash re-does a market instead of losing it.
import { categoryOfTags, ownerKnobs } from '../core/calibration/category.js';
import { eligibility, sampleMarket, parseGammaTime } from '../core/calibration/sample.js';
import { buildBins, aggregateSamplesV2, buildBinsV2, statusPlan, binFlips } from '../core/calibration/bins.js';
import CONFIG from '../core/calibration/config.json' with { type: 'json' };
import CONFIG_V1 from '../core/calibration/config-v1.json' with { type: 'json' };

export const BATCH = 200;
export const ERROR_RATE_ABORT = 0.05;
export const ERROR_RATE_MIN_FETCHES = 50;

const parseList = (v) => {
  if (Array.isArray(v)) return v;
  try { const x = JSON.parse(v); return Array.isArray(x) ? x : null; } catch { return null; }
};

class AbortRun extends Error {}
class BudgetStop extends Error {}

/**
 * @param {any} deps
 * @param {{walks: object[], budgetMs: number, concurrency?: number, dryRun?: boolean, sink?: any,
 *          watermark?: string|null, advanceWatermark?: boolean, clock?: () => number, onProgress?: (s: object) => void}} opts
 * @returns {Promise<Record<string, any>>} the run summary; an aborted run carries no bins fields, a dry run carries `bins`
 */
export async function runCalibrationRefresh(deps, { walks, budgetMs, concurrency = 8, dryRun = false, sink = null, watermark = null, advanceWatermark = true, clock = Date.now, onProgress }) {
  if (dryRun && !sink) throw new Error('runCalibrationRefresh: dryRun needs a sink');
  const t0 = clock();
  const startedAt = new Date(t0).toISOString();
  const elapsed = () => clock() - t0;
  const s = {
    status: 'complete', events: 0, markets: 0, eligible: 0, alreadyProcessed: 0, fetched: 0, sampled: 0, samples: 0,
    fromOpenEvents: 0, excluded: {}, unmappedTags: {}, historyErrors: 0,
  };
  const bump = (o, k, n = 1) => { o[k] = (o[k] ?? 0) + n; };
  const seen = new Set();
  let pending = [];
  let outOfBudget = false;

  async function processBatch(batch) {
    if (!batch.length) return;
    const ids = batch.map((b) => String(b.m.id));
    const todo = dryRun ? ids.filter((id) => !sink.has(id)) : await deps.store.filterUnprocessed(ids);
    const want = new Set(todo);
    s.alreadyProcessed += batch.length - want.size;
    const work = batch.filter((b) => want.has(String(b.m.id)));
    const samples = [], ledger = [];
    let next = 0;
    async function worker() {
      while (next < work.length) {
        if (elapsed() > budgetMs) { outOfBudget = true; return; }
        const { m, ev, category, source } = work[next++];
        const yes = String(parseList(m.clobTokenIds)[0]);
        let history;
        s.fetched++;
        try {
          history = await deps.ingest.getPriceHistory(yes);
        } catch (e) {
          s.historyErrors++;
          bump(s.excluded, 'history_error');
          if (s.historyErrors <= 5) deps.log('[calibration] history error', String(m.id), String(e?.message ?? e));
          if (s.fetched >= ERROR_RATE_MIN_FETCHES && s.historyErrors / s.fetched > ERROR_RATE_ABORT) {
            throw new AbortRun(`history_error rate ${s.historyErrors}/${s.fetched} > ${ERROR_RATE_ABORT}`);
          }
          continue;
        }
        const r = sampleMarket(m, history, { category, eventId: ev.id });
        if (r.excluded) bump(s.excluded, r.excluded);
        if (r.samples.length) { s.sampled++; s.samples += r.samples.length; }
        if (source === 'openEvents') s.fromOpenEvents++;
        samples.push(...r.samples);
        ledger.push({
          market_id: String(m.id), event_id: ev.id == null ? null : String(ev.id), tags: ev.tags ?? [], category,
          closed_at: new Date(parseGammaTime(m.closedTime)).toISOString(), // eligible => parseable
          n_samples: r.samples.length, no_sample_reason: r.samples.length ? null : r.excluded, series_sha256: r.samples[0]?.seriesSha256 ?? null,
        });
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, work.length) }, worker));
    if (dryRun) {
      await sink.write({ samples, ledger });
    } else {
      if (samples.length) await deps.store.upsertSamples(samples);
      if (ledger.length) await deps.store.recordMarkets(ledger);
    }
    onProgress?.({ ...s, ms: elapsed() });
  }

  try {
    for (const walk of walks) {
      if (outOfBudget) break;
      const w = await deps.ingest.walkResolvedMarkets({
        ...walk,
        onEvent: async (ev) => {
          // budget is enforced while WALKING too (a day of already-processed markets never reaches a worker)
          if (outOfBudget || elapsed() > budgetMs) { outOfBudget = true; throw new BudgetStop(); }
          s.events++;
          const { category } = categoryOfTags(ev.tags);
          if (category === 'other') for (const t of ev.tags ?? []) bump(s.unmappedTags, t);
          for (const m of ev.markets ?? []) {
            s.markets++;
            const id = String(m.id);
            if (seen.has(id)) continue; // window bounds overlap; counts are of distinct ids
            seen.add(id);
            const why = eligibility(m);
            if (why) { bump(s.excluded, why); continue; }
            s.eligible++;
            pending.push({ m, ev, category, source: walk.source });
          }
          if (pending.length >= BATCH) { const b = pending; pending = []; await processBatch(b); }
        },
      });
      if (w?.shrunkPages) { s.shrunkPages = (s.shrunkPages ?? 0) + w.shrunkPages; deps.log('[calibration] gamma pages served only at a smaller limit', w.shrunkPages); }
    }
    if (!outOfBudget) { const b = pending; pending = []; await processBatch(b); }
  } catch (e) {
    if (e instanceof BudgetStop) {
      outOfBudget = true;
    } else if (e instanceof AbortRun) {
      s.status = 'aborted';
      s.reason = e.message;
      deps.log('[calibration] ABORTED', e.message);
      return { ...s, unmappedTags: topN(s.unmappedTags, 30), ms: elapsed() };
    } else {
      throw e;
    }
  }
  if (outOfBudget) s.status = 'partial';

  // rebuild bins over ALL stored samples (or, dry, over the sink): v2, or v1 while the v2 RPC is missing
  // Advance only when the whole range was walked AND every history fetch succeeded: an errored market is not in
  // the ledger, and a watermark past its event would never walk it again. Partial / errors / a sub-range
  // (advanceWatermark false) keep the previous watermark; the ledger makes re-walking cheap.
  const nextWatermark = s.status === 'complete' && s.historyErrors === 0 && advanceWatermark ? startedAt : watermark;
  let version, bins;
  if (dryRun) {
    const built = buildBinsV2(aggregateSamplesV2(sink.samples()), CONFIG, statusPlan(null, clock()));
    ({ version, bins } = built);
    Object.assign(s, { binsMethod: 'v2', statusMode: built.mode, flips: binFlips(null, bins, built.mode).length });
  } else {
    const r = await rebuildAndWriteBins(deps.store, deps.log, { nowMs: clock(), watermark: nextWatermark });
    ({ version, bins } = r);
    Object.assign(s, {
      binsMethod: r.binsMethod, ...(r.statusMode ? { statusMode: r.statusMode, flips: r.flips.length } : {}),
      countsSource: r.countsSource, storedSamples: r.sampleCount, storedMarkets: r.marketCount,
    });
  }
  const count = (st) => bins.filter((b) => b.status === st).length;
  return {
    ...s, unmappedTags: topN(s.unmappedTags, 30), binsVersion: version, bins: dryRun ? bins : undefined,
    live: count('live'), unconfirmed: count('unconfirmed'), collecting: count('collecting'),
    watermark: nextWatermark, ms: elapsed(),
  };
}

function topN(o, n) {
  return Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n));
}

/**
 * Rebuild the bins over ALL stored samples and write them (the refresh's last step; also the backfill's --apply).
 * v2: readAggregatesV2 -> statusPlan(latest stored bins, nowMs) -> buildBinsV2; flips (review / baseline) written
 * BEFORE the bins row (idempotent per bins_version + bin_key). readAggregatesV2 absent or null (0032 missing) ->
 * LOUD log and the v1 build with the frozen v1 knobs.
 * store = { readAggregates, readCounts, writeBins, readAggregatesV2?, readLatestBins?, writeBinFlips? }
 */
export async function rebuildAndWriteBins(store, log, { nowMs, watermark }) {
  let built, flips = [], binsMethod = 'v2', knobs = ownerKnobs(CONFIG);
  const v2 = typeof store.readAggregatesV2 === 'function' ? await store.readAggregatesV2(CONFIG.bands) : null;
  if (v2 === null) {
    log('[calibration] CALIBRATION V2 RPC MISSING: building v1 bins (apply migration 0032)');
    binsMethod = 'v1_fallback';
    knobs = ownerKnobs(CONFIG_V1);
    built = { ...buildBins(await store.readAggregates(), CONFIG_V1), mode: null };
  } else {
    const prior = typeof store.readLatestBins === 'function' ? await store.readLatestBins() : null;
    const plan = statusPlan(prior, nowMs);
    built = buildBinsV2(v2, CONFIG, plan);
    flips = binFlips(prior, built.bins, plan.mode);
  }
  const { version, bins } = built;
  const counts = await store.readCounts();
  const builtAt = new Date(nowMs).toISOString();
  if (flips.length) {
    if (typeof store.writeBinFlips !== 'function') throw new Error('calibration rebuild: a v2 build has flips but the store has no writeBinFlips');
    await store.writeBinFlips(flips, { binsVersion: version, builtAt });
    log('[calibration] bin status flips', JSON.stringify({ mode: built.mode, version, flips }));
  }
  await store.writeBins({ version, bins, sampleCount: counts.samples, marketCount: counts.marketsWithSamples, watermark, config: knobs, builtAt });
  return {
    version, bins, binsMethod, statusMode: built.mode, flips, builtAt,
    sampleCount: counts.samples, marketCount: counts.marketsWithSamples, countsSource: counts.source,
  };
}
