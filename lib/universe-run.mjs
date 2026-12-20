// lib/universe-run.mjs — universe refresh runner, pure of I/O (deps injected).
// Walks the full gamma universe, classifies each event's structure (text-only), and replaces the
// stored universe ONLY when the whole walk finished inside the budget. Any failure / overrun /
// empty result writes NOTHING (a partial universe would silently drop edges from every scan).
//
// deps = { ingest: { listUniverse }, store: { writeUniverseSplit? | writeUniverse, readLatestBins? }, log }
//
// Layout (plan 2.3): with store.writeUniverseSplit the structures go to 64 content-addressed shards + a fee piece
// under a manifest version, and `cal` / `calSuppressed` go to their own small row (lib/universe-codec.mjs). The store
// writes only pieces not already stored and always re-stamps the pointer (D30 freshness), and falls back to the
// combined layout (enc.combined()) while migration 0030 is missing. Without writeUniverseSplit (old callers,
// tests) the combined payload goes to store.writeUniverse as before.
//
// Calibration (phase 2) rides along AFTER the phase-1 work and can never stop the universe from being written:
// with store.readLatestBins it picks calibration candidates from gamma quotes and stores them, with every live bin
// they were chosen against, as `cal` in the same payload. No bins -> cal null; any calibration error -> cal null,
// summary calibration 'aborted', universe still written. Bins older than SUPPRESS_AGE_H (48 h, lib/calibration-age.mjs)
// -> NO cal, summary calibration 'bins_stale', and the payload carries `calSuppressed` {reason:'bins_stale',
// binsVersion, binsBuiltAt} so the scan closes every open calibration signal with reason bins_stale (stale bins
// suppress signals; they are never rated on old bins). cal.binsBuiltAt stamps each signal (omitted when absent).
import { classifyEventStructure } from '../core/edges/structure.js';
import { encodeUniverse, encodeShardedUniverse, encodeCal } from './universe-codec.mjs';
import { findCandidates } from '../core/calibration/candidates.js';
import { liveBinsOf } from '../core/calibration/bins.js';
import { ratingKnobsOf, ratingConfigOf } from '../core/calibration/category.js';
import { feeFnFromSchedule } from './ingest/fees.mjs';
import { binsAreStale, SUPPRESS_AGE_H } from './calibration-age.mjs';

// key-sorted JSON so equal schedules dedupe regardless of field order
const canonicalJson = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

/**
 * @param {any} deps
 * @param {{budgetMs:number, clock?:() => number, calReserveMs?:number, calTimeoutMs?:number}} opts
 * @returns {Promise<any>}
 */
export async function runUniverseRefresh(deps, { budgetMs, clock = Date.now, calReserveMs = 60_000, calTimeoutMs = 20_000 }) {
  const t0 = clock();
  const elapsed = () => clock() - t0;
  const abort = (reason, extra = {}) => {
    const out = { status: 'aborted', events: 0, structures: 0, ms: elapsed(), reason, ...extra };
    deps.log('[universe] aborted', JSON.stringify(out));
    return out;
  };

  let events;
  try {
    events = await deps.ingest.listUniverse();
  } catch (e) {
    return abort(`listUniverse failed: ${e?.message ?? e}`);
  }
  if (elapsed() > budgetMs) return abort('budget_exceeded', { events: events.length });

  const structures = [];
  const wanted = new Set();
  for (const ev of events) {
    const s = classifyEventStructure(ev);
    if (!s) continue;
    structures.push(s);
    for (const l of s.legs) { wanted.add(l.yesToken); wanted.add(l.noToken); }
  }

  // tokenId -> index into feeSchedules (distinct {feesEnabled, feeSchedule} objects; only a handful exist).
  // Both tokens of a leg share one market, so one `fee` index per stored leg; null = no fee info.
  const feeSchedules = [];
  const feeIdx = new Map(); // canonical JSON -> index
  const tokenFee = new Map(); // String(tokenId) -> index
  const marketFee = new Map(); // market object -> index (calibration candidates)
  for (const ev of events) {
    for (const m of ev.markets ?? []) {
      let idx = null;
      if (m.feesEnabled !== undefined || m.feeSchedule !== undefined) {
        const info = { feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule };
        const key = canonicalJson(info);
        if (!feeIdx.has(key)) { feeIdx.set(key, feeSchedules.length); feeSchedules.push(JSON.parse(key)); }
        idx = feeIdx.get(key);
      }
      marketFee.set(m, idx);
      for (const t of m.clobTokenIds ?? []) if (wanted.has(String(t))) tokenFee.set(String(t), idx);
    }
  }
  const stored = structures.map((s) => ({
    ...s,
    legs: s.legs.map((l) => ({ ...l, fee: tokenFee.get(String(l.yesToken)) ?? null })),
  }));

  if (elapsed() > budgetMs) return abort('budget_exceeded', { events: events.length, structures: structures.length });
  // An empty classification is far more likely an upstream anomaly than a real empty market;
  // never overwrite a good stored universe with nothing.
  if (structures.length === 0) return abort('no_structures', { events: events.length });

  // ── calibration (isolated; never blocks the universe write) ──
  let cal = null, calSuppressed = null, calibration = 'off', calCandidates = 0, calDropped = 0, calReason;
  if (typeof deps.store.readLatestBins === 'function' && budgetMs - elapsed() < calReserveMs) {
    calibration = 'skipped_budget';
    deps.log('[universe] calibration skipped: too little budget left (universe still written)');
  } else if (typeof deps.store.readLatestBins === 'function') {
    try {
      let timer;
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`readLatestBins timed out after ${calTimeoutMs} ms`)), calTimeoutMs); });
      const bins = await Promise.race([deps.store.readLatestBins(), timeout]).finally(() => clearTimeout(timer));
      if (!bins) {
        calibration = 'no_bins';
        deps.log('[universe] no bins');
      } else if (binsAreStale(bins.builtAt, clock())) {
        calibration = 'bins_stale';
        calSuppressed = { reason: 'bins_stale', binsVersion: bins.version, ...(bins.builtAt ? { binsBuiltAt: bins.builtAt } : {}) };
        deps.log('[universe] CALIBRATION SUPPRESSED: bins are stale', JSON.stringify({ ...calSuppressed, maxAgeH: SUPPRESS_AGE_H }));
      } else {
        const liveBins = liveBinsOf([...bins.bins.values()]);
        // rate with the bins' OWN bands + price-gap rule (v1 bins: v1 bands, 1¢ guard; v2: ½ band width)
        const knobs = ratingKnobsOf(bins.config);
        const r = findCandidates(events, liveBins, {
          now: clock(),
          feeIndexOf: (m) => marketFee.get(m) ?? null,
          feeFnOfMarket: (m) => feeFnFromSchedule({ feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule }),
        }, ratingConfigOf(knobs));
        // disputed (PR 6.4): ids of otherwise-eligible markets whose UMA resolution is disputed (no candidate, no
        // signal); the scan closes an open signal on one with reason resolution_disputed. Omitted when empty.
        cal = { binsVersion: bins.version, ...(bins.builtAt ? { binsBuiltAt: bins.builtAt } : {}), knobs, liveBins, candidates: r.candidates,
          ...(r.disputed?.length ? { disputed: r.disputed } : {}) };
        calCandidates = r.candidates.length;
        calDropped = r.dropped;
        calibration = 'complete';
        if (r.dropped > 0) deps.log('[universe] CALIBRATION CANDIDATES CAPPED', JSON.stringify({ kept: calCandidates, dropped: r.dropped }));
      }
    } catch (e) {
      cal = null;
      calSuppressed = null;
      calibration = 'aborted';
      calReason = String(e?.message ?? e);
      deps.log('[universe] CALIBRATION ABORTED (universe still written)', calReason);
    }
  }

  const split = typeof deps.store.writeUniverseSplit === 'function';
  /** @type {any} the sharded encoding (split store: { sharded, cal }) or the legacy chunked one */
  let enc;
  try {
    const combined = () => encodeUniverse({ structures: stored, feeSchedules, events: events.length, cal, calSuppressed });
    enc = split
      ? { sharded: encodeShardedUniverse({ structures: stored, feeSchedules }), cal: encodeCal({ cal, calSuppressed }), combined }
      : combined();
  } catch (e) {
    return abort(`encodeUniverse failed: ${e?.message ?? e}`, { events: events.length, structures: structures.length });
  }
  if (elapsed() > budgetMs) return abort('budget_exceeded', { events: events.length, structures: structures.length });
  let written;
  try {
    written = split
      ? await deps.store.writeUniverseSplit(enc, { events: events.length })
      : await deps.store.writeUniverse(enc, { events: events.length });
  } catch (e) {
    return abort(`writeUniverse failed: ${e?.message ?? e}`, { events: events.length, structures: structures.length });
  }
  if (written?.cleanupError) deps.log('[universe] old-chunk cleanup failed (new universe is live)', written.cleanupError);
  const sEnc = split ? enc.sharded : enc;
  const out = {
    status: 'complete', events: events.length, structures: structures.length,
    bytes: sEnc.bytes, gzBytes: sEnc.gzBytes, chunks: split ? sEnc.pieces.length : sEnc.chunks.length, ms: elapsed(),
    ...(split ? {
      layout: written?.layout ?? 'sharded', version: sEnc.version, piecesWritten: written?.piecesWritten ?? null,
      calVersion: enc.cal.version, calGzBytes: enc.cal.gzBytes,
    } : {}),
    calibration, calCandidates, calDropped, ...(calReason ? { calReason } : {}),
  };
  deps.log('[universe]', JSON.stringify(out));
  return out;
}
