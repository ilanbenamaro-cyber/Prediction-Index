// lib/scan-run.mjs — one edge scan, pure of I/O (deps injected).
// A scan that fails or overruns its budget writes NOTHING: a partial edges_current would make the
// next diff emit false `closed` events. Invalid edges are logged loudly and dropped.
//
// deps = { ingest: { getBooks }, store: { readUniverse, readCurrent, writeScan, readCalCurrent?, writeCalScan? }, log,
//          detectEdges?, validateEdge?, diffEdges?, detectCalibration?, validateSignal?, alerts? }
//
// Alerts (plan 6.2): when deps.alerts is a function, a COMPLETE run calls it last with the scan's own results
// ({ edges: next, edgePrev, signals, signalPrev, nowMs }; signals only when calibration completed) and puts what it
// returns under `alerts`. It runs after every write, in its own try block: an alert failure never changes the run's
// status (lib/alerts/run.mjs never throws; a throw here is caught and reported as alerts.status 'failed').
//
// Calibration (phase 2) runs only AFTER the edge write completed, in its own try block with its own book fetch:
// the edge path (tokens, the single edge getBooks, detect, write) is exactly phase 1's. Calibration outcomes:
// 'off' (store deps absent) | 'no_bins' (universe has no cal) | 'skipped_budget' (nothing written) |
// 'aborted' (+ calReason; nothing more written; the route answers 503) | 'complete' |
// 'bins_stale' (universe.calSuppressed: bins too old to rate on -> every open signal closes with reason bins_stale).
// Close reasons (calibration_events.reason, free text, no CHECK constraint): CAL_CLOSE_REASONS.
// Close grace (plan R2, lib/edges-diff.mjs): both diffs run with grace CLOSE_GRACE unless the store's readCurrent map
// says migration 0028's columns are missing (`prev.graceColumns === false`: the old close-on-first-miss behaviour, the
// store has already logged that loudly). Calibration resizes at CAL_RESIZE_FRAC. bins_stale closes at once (grace 0):
// a deliberate suppression is not a read gap. Both diffs hold same-counted-status resizes for RESIZE_COOLDOWN_MS
// (counted-status changes are logged at once); the summary counts them as cooled / calCooled.
import { detectEdges as realDetect } from '../core/edges/detect.js';
import { validateEdge as realValidate } from '../core/edges/validate.js';
import { feeFnFromSchedule } from './ingest/fees.mjs';
import { diffEdges as realDiff, CLOSE_GRACE, CAL_RESIZE_FRAC, RESIZE_COOLDOWN_MS } from './edges-diff.mjs';
import { detectCalibration as realDetectCal } from '../core/calibration/signal.js';
import { ratingConfigOf } from '../core/calibration/category.js';
import { validateSignal as realValidateSignal } from '../core/calibration/validate.js';

export const CAL_MIN_BUDGET_MS = 15_000;
/** Every reason a calibration signal can close with. bins_stale = the universe suppressed calibration because the
 *  bins are older than lib/calibration-age.mjs SUPPRESS_AGE_H; resolution_disputed (PR 6.4) = the market's UMA
 *  resolution is disputed (universe cal.disputed), which wins over the bin reasons; the record (D35) ignores closed
 *  events either way. */
export const CAL_CLOSE_REASONS = Object.freeze(['bin_not_live', 'no_longer_qualifies', 'bins_stale', 'resolution_disputed']);

/** Calibration diff on top of diffEdges: a bins-version change is forced into `resized` so the log always shows
 *  which bins rated a signal; closed ids get a reason (`disputed`: market ids whose resolution is disputed, PR 6.4).
 *  Exported for tests. */
export function diffCalibration(prev, next, liveBins, diffFn = realDiff, disputed = []) {
  const diff = diffFn(prev, next, { grace: graceFor(prev), resizeFrac: CAL_RESIZE_FRAC, cooldownMs: RESIZE_COOLDOWN_MS });
  const resized = new Set(diff.resized.map((s) => s.id));
  for (const [id, s] of next) {
    const p = prev.get(id);
    if (p && !resized.has(id) && p.logged?.binsVersion !== s.binsVersion) { diff.resized.push(s); resized.add(id); }
  }
  const disputedIds = new Set((disputed ?? []).map(String));
  const closeReasons = new Map(diff.closed.map((s) => [s.id, disputedIds.has(String(s.marketId)) ? 'resolution_disputed'
    : liveBins && liveBins[s.binKey] ? 'no_longer_qualifies' : 'bin_not_live']));
  return { diff, closeReasons };
}

/** Close grace for a readCurrent() map: CLOSE_GRACE, or 0 when the store reported 0028's columns missing. */
export const graceFor = (prev) => (prev?.graceColumns === false ? 0 : CLOSE_GRACE);

async function runCalibration(deps, { universe, books, budgetMs, elapsed, nowMs, diffFn, seen = /** @type {any} */ ({}) }) {
  const cal = universe.cal;
  if (!cal && universe.calSuppressed?.reason === 'bins_stale') return closeAllStale(deps, { universe, budgetMs, elapsed, diffFn });
  if (!cal || !Array.isArray(cal.candidates)) return { calibration: 'no_bins' };
  if (budgetMs - elapsed() < CAL_MIN_BUDGET_MS) return { calibration: 'skipped_budget', calCandidates: cal.candidates.length };
  const detect = deps.detectCalibration ?? realDetectCal;
  const validate = deps.validateSignal ?? realValidateSignal;
  const schedules = universe.feeSchedules ?? [];
  const need = [];
  for (const c of cal.candidates) for (const t of [String(c.yesToken), String(c.noToken)]) if (!books.has(t)) need.push(t);
  const extra = need.length ? await deps.ingest.getBooks([...new Set(need)]) : new Map();
  const allBooks = new Map([...books, ...extra]);
  if (elapsed() > budgetMs) return { calibration: 'skipped_budget', calCandidates: cal.candidates.length };

  // the bins' own bands + gap rule (cal.knobs, written by the universe; absent = a pre-v2 universe = v1 bins)
  const ratingCfg = ratingConfigOf(cal.knobs);
  const next = new Map();
  for (const c of cal.candidates) {
    const info = c.fee == null ? null : schedules[c.fee] ?? null;
    const fn = info ? feeFnFromSchedule(info) : null;
    const sigs = detect(c, allBooks, {
      liveBins: cal.liveBins, binsVersion: cal.binsVersion, binsBuiltAt: cal.binsBuiltAt, now: nowMs,
      feeFnOf: () => fn, feeInfoOf: () => info,
    }, ratingCfg);
    for (const sgl of sigs) {
      const v = validate(sgl);
      if (!v.ok) {
        deps.log('[scan] INVALID CALIBRATION SIGNAL dropped', JSON.stringify({ id: sgl?.id, marketId: sgl?.marketId, errors: v.errors }));
        continue;
      }
      next.set(sgl.id, sgl);
    }
  }
  if (elapsed() > budgetMs) return { calibration: 'skipped_budget', calCandidates: cal.candidates.length };
  const prev = await deps.store.readCalCurrent();
  const { diff, closeReasons } = diffCalibration(prev, next, cal.liveBins, diffFn, cal.disputed);
  if (elapsed() > budgetMs) return { calibration: 'skipped_budget', calCandidates: cal.candidates.length };
  const w = await deps.store.writeCalScan({ next, diff, prev, closeReasons });
  seen.next = next; // for the alerts step (written signals only)
  seen.prev = prev;
  return {
    calibration: 'complete', calWriter: w?.via ?? null, ...(w?.fallback ? { calWriterFallback: w.fallback } : {}), calCandidates: cal.candidates.length, calBookTokens: need.length, calSignals: next.size,
    calOpened: diff.opened.length, calResized: diff.resized.length, calClosed: diff.closed.length,
    calAbsent: diff.absent?.size ?? 0, calReturned: diff.returned?.size ?? 0, calGrace: graceFor(prev), calCooled: diff.cooled?.length ?? 0,
  };
}

/** Stale bins suppress signals: an empty next set closes every open signal, each with reason bins_stale. */
async function closeAllStale(deps, { universe, budgetMs, elapsed, diffFn }) {
  if (budgetMs - elapsed() < CAL_MIN_BUDGET_MS) return { calibration: 'skipped_budget', calCandidates: 0 };
  const prev = await deps.store.readCalCurrent();
  const next = new Map();
  const diff = diffFn(prev, next, { grace: 0, resizeFrac: CAL_RESIZE_FRAC });
  const closeReasons = new Map(diff.closed.map((s) => [s.id, 'bins_stale']));
  if (elapsed() > budgetMs) return { calibration: 'skipped_budget', calCandidates: 0 };
  if (diff.closed.length) {
    await deps.store.writeCalScan({ next, diff, prev, closeReasons });
    deps.log('[scan] CALIBRATION SUPPRESSED (bins stale): closed open signals', JSON.stringify({ closed: diff.closed.length, ...universe.calSuppressed }));
  }
  return { calibration: 'bins_stale', calCandidates: 0, calSignals: 0, calOpened: 0, calResized: 0, calClosed: diff.closed.length };
}

/**
 * @param {any} deps
 * @param {{budgetMs:number, now:number|Date, maxUniverseAgeMs?:number, clock?:() => number}} opts
 * @returns {Promise<any>}
 */
export async function runScan(deps, { budgetMs, now, maxUniverseAgeMs = 45 * 60_000, clock = Date.now }) {
  const detect = deps.detectEdges ?? realDetect;
  const validate = deps.validateEdge ?? realValidate;
  const diffFn = deps.diffEdges ?? realDiff;
  const t0 = clock();
  const elapsed = () => clock() - t0;
  const base = { structures: 0, tokens: 0, missingBooks: 0, edges: 0, tradable: 0, opened: 0, resized: 0, closed: 0 };
  const abort = (reason, extra = {}) => {
    const out = { status: 'aborted', ...base, ...extra, ms: elapsed(), reason };
    deps.log('[scan] aborted', JSON.stringify(out));
    return out;
  };
  const nowMs = now instanceof Date ? now.getTime() : Number(now);

  let universe;
  try {
    universe = await deps.store.readUniverse();
  } catch (e) {
    return abort(`readUniverse failed: ${e?.message ?? e}`);
  }
  if (elapsed() > budgetMs) return abort('budget_exceeded');
  const age = universe ? nowMs - Date.parse(universe.refreshedAt) : NaN;
  if (!universe || !Number.isFinite(age) || age < 0 || age > maxUniverseAgeMs) return abort('universe_stale');

  const { structures, feeSchedules } = universe;
  const tokenSet = new Set();
  const tokenFeeFn = new Map(); // token -> fee fn | null (leg.fee indexes feeSchedules; both tokens share the leg's market)
  for (const s of structures) {
    for (const l of s.legs) {
      tokenSet.add(l.yesToken); tokenSet.add(l.noToken);
      const fn = l.fee == null ? null : feeFnFromSchedule((feeSchedules ?? [])[l.fee]);
      tokenFeeFn.set(l.yesToken, fn); tokenFeeFn.set(l.noToken, fn);
    }
  }
  const tokens = [...tokenSet];
  base.structures = structures.length;
  base.tokens = tokens.length;
  base.universeCacheHit = universe.cacheHit === true;
  if (universe.calSource) base.universeCalSource = universe.calSource; // 'row' | 'chunks' | 'chunks_no_table' (0030 missing)
  if (Number.isFinite(universe.piecesFetched)) base.universePiecesFetched = universe.piecesFetched; // sharded: pieces downloaded this minute

  let books;
  try {
    books = await deps.ingest.getBooks(tokens);
  } catch (e) {
    return abort(`getBooks failed: ${e?.message ?? e}`);
  }
  base.missingBooks = tokens.filter((t) => !books.has(t)).length; // gaps in an otherwise successful /books
  if (elapsed() > budgetMs) return abort('budget_exceeded');

  const feeFnOf = (token) => tokenFeeFn.get(token) ?? null;
  const next = new Map();
  try {
    for (const s of structures) {
      for (const edge of detect(s, books, { feeFnOf, now: nowMs })) {
        const v = validate(edge);
        if (!v.ok) {
          deps.log('[scan] INVALID EDGE dropped', JSON.stringify({ id: edge?.id, eventId: edge?.eventId, errors: v.errors }));
          continue;
        }
        next.set(edge.id, edge);
      }
    }
  } catch (e) {
    return abort(`detect failed: ${e?.message ?? e}`);
  }
  if (elapsed() > budgetMs) return abort('budget_exceeded');

  let diff, grace, written, prev;
  try {
    prev = await deps.store.readCurrent();
    grace = graceFor(prev);
    diff = diffFn(prev, next, { grace, cooldownMs: RESIZE_COOLDOWN_MS });
    if (elapsed() > budgetMs) return abort('budget_exceeded');
    written = await deps.store.writeScan({ next, diff, prev });
  } catch (e) {
    return abort(`store failed: ${e?.message ?? e}`);
  }

  /** @type {Record<string, any>} the run summary (logged as JSON); calibration fields are added below */
  const out = {
    status: 'complete', ...base,
    edges: next.size,
    tradable: [...next.values()].filter((e) => e.tradable).length,
    opened: diff.opened.length, resized: diff.resized.length, closed: diff.closed.length,
    absent: diff.absent?.size ?? 0, returned: diff.returned?.size ?? 0, grace, cooled: diff.cooled?.length ?? 0,
    writer: written?.via ?? null, ...(written?.fallback ? { writerFallback: written.fallback } : {}),
    ms: elapsed(),
  };

  // ── calibration: after the edge write, isolated (Review Focus 4) ──
  const calSeen = /** @type {{ next?: Map<string, any>, prev?: Map<string, any> }} */ ({});
  if (typeof deps.store.readCalCurrent === 'function' && typeof deps.store.writeCalScan === 'function') {
    try {
      Object.assign(out, await runCalibration(deps, { universe, books, budgetMs, elapsed, nowMs, diffFn, seen: calSeen }));
    } catch (e) {
      out.calibration = 'aborted';
      out.calReason = String(e?.message ?? e);
      deps.log('[scan] CALIBRATION ABORTED (edges were written)', out.calReason);
    }
    out.ms = elapsed();
  } else {
    out.calibration = 'off';
  }

  // ── alerts: last, isolated; never changes the run's status (plan 6.2) ──
  if (typeof deps.alerts === 'function') {
    if (elapsed() > budgetMs) out.alerts = { status: 'skipped_budget' };
    else {
      try {
        out.alerts = await deps.alerts({ edges: next, edgePrev: prev, signals: calSeen.next ?? new Map(), signalPrev: calSeen.prev ?? new Map(), nowMs });
      } catch (e) {
        out.alerts = { status: 'failed' };
        deps.log('[scan] ALERTS FAILED (the scan itself completed)', String(e?.message ?? e));
      }
    }
    out.ms = elapsed();
  }
  deps.log('[scan]', JSON.stringify(out));
  return out;
}
