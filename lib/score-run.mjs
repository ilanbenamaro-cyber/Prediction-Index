// lib/score-run.mjs — one scoring run (hourly /api/score), pure of I/O (deps injected).
//
// deps = { store: { readSignalLogs, readLiveScores, insertScores }, ingest: { getClosedMarkets }, log }
//
// For each signal log: basis 'qualified' = its first counted opened/resized event (events in seq order); if none,
// basis 'anchor' = the event at its anchor seq (the "not counted" record). Keys already live are skipped, except a
// pre-resolution exclusion (live status 'excluded', pnl null, no legs): once all legs are final it gets a superseding
// 'excluded' row (same reason) carrying the would-be score (spec §7, controller ruling R3).
// Candidates are walked from a stateless hourly rotation offset (no starvation behind permanently-open signals),
// capped at maxSignals, in slices of SLICE: per slice one getClosedMarkets (deduped ids) -> score -> insert, then
// the budget is checked before the next slice, so progress persists every run. Over budget after >= 1 slice =>
// 'complete' with `remaining` > 0; over budget with zero slices => 'aborted' / 'budget_no_progress'.
// A gamma or DB error => 'aborted', nothing further written (earlier slices stay). Malformed payloads (incl. a leg
// with no marketId) count in `errors`; the route answers 503 when errors > 0 (valid rows are still written).
import { qualifyingEvent, scoreSignal, awaitingResolution } from '../core/record/score.js';

export const SLICE = 200;
const HOUR_MS = 3_600_000;
const keyOf = (kind, signalId, basis) => `${kind}|${signalId}|${basis}`;
const marketIdOf = (v) => {
  if (v == null || v === '') throw new Error('leg has no marketId');
  return String(v);
};
const legIdsOf = (kind, payload) => (kind === 'calibration'
  ? [marketIdOf(payload.marketId)]
  : payload.legs.map((l) => marketIdOf(l.marketId)));
const isPendingExclusion = (live) => live.status === 'excluded' && live.pnl == null && live.legCount === 0;

/** Candidates in log order. Exported for tests. */
export function selectCandidates(logs, live) {
  const out = [];
  let errors = 0;
  const bad = [];
  for (const lg of logs) {
    const events = [...lg.events].sort((a, b) => a.seq - b.seq); // lower seq wins among duplicate opened events
    let basis = 'qualified';
    let ev = qualifyingEvent(events);
    if (!ev) {
      if (lg.anchorSeq == null) continue;
      basis = 'anchor';
      ev = events.find((e) => e.seq === lg.anchorSeq) ?? null;
      if (!ev) { errors++; bad.push(`${lg.kind}|${lg.signalId}: anchor seq ${lg.anchorSeq} has no event`); continue; }
    }
    const l = live.get(keyOf(lg.kind, lg.signalId, basis));
    if (l && !isPendingExclusion(l)) continue;
    out.push({ kind: lg.kind, signalId: lg.signalId, basis, eventSeq: ev.seq, payload: ev.payload, exclusion: l ?? null });
  }
  return { candidates: out, errors, bad };
}

/** Stateless rotation start: advances `step` candidates per hour, so permanently-open candidates at the front of the
 *  log cannot starve the rest. Exported for tests. */
export function rotationOffset(nowMs, n, step) {
  if (n <= 0) return 0;
  return (Math.floor(nowMs / HOUR_MS) * step) % n;
}

/**
 * @param {any} deps
 * @param {{now:number|Date, budgetMs:number, maxSignals?:number, clock?:() => number}} opts
 * @returns {Promise<{status:'complete'|'aborted', candidates:number, scored:number, voided:number, open:number,
 *   awaiting:number, remaining:number, errors:number, exclusionsResolved:number, slices:number, ms:number, reason?:string}>}
 */
export async function runScore(deps, { now, budgetMs, maxSignals = 2000, clock = Date.now }) {
  const t0 = clock();
  const elapsed = () => clock() - t0;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const s = { candidates: 0, scored: 0, voided: 0, open: 0, awaiting: 0, remaining: 0, errors: 0, exclusionsResolved: 0, slices: 0 };
  let processed = 0;
  const finish = (status, reason) => {
    s.remaining = s.candidates - processed;
    const out = { status, ...s, ms: elapsed(), ...(reason ? { reason } : {}) };
    deps.log(status === 'aborted' ? '[score] aborted' : '[score]', JSON.stringify(out));
    return out;
  };

  let logs, live;
  try {
    [logs, live] = await Promise.all([deps.store.readSignalLogs(), deps.store.readLiveScores()]);
  } catch (e) {
    return finish('aborted', `store read failed: ${e?.message ?? e}`);
  }
  const sel = selectCandidates(logs, live);
  for (const b of sel.bad) deps.log('[score] SIGNAL SKIPPED', b);
  s.errors += sel.errors;
  const all = sel.candidates;
  s.candidates = all.length;

  const cap = Math.max(0, Math.min(maxSignals, all.length));
  const off = rotationOffset(nowMs, all.length, Math.max(1, Math.min(SLICE, maxSignals)));
  const batch = [];
  for (let i = 0; i < cap; i++) batch.push(all[(off + i) % all.length]);

  for (let i = 0; i < batch.length; i += SLICE) {
    if (elapsed() > budgetMs) {
      // over budget: progress so far is kept; zero slices done must not look green
      return s.slices === 0 ? finish('aborted', 'budget_no_progress') : finish('complete');
    }
    const slice = batch.slice(i, i + SLICE);
    const work = [];
    const ids = new Set();
    for (const c of slice) {
      try {
        const legIds = legIdsOf(c.kind, c.payload);
        for (const id of legIds) ids.add(id);
        work.push({ ...c, legIds });
      } catch (e) {
        s.errors++;
        deps.log('[score] MALFORMED PAYLOAD', `${c.kind}|${c.signalId}@${c.eventSeq}`, e?.message ?? String(e));
      }
    }

    let markets = new Map();
    if (work.length) {
      try {
        markets = await deps.ingest.getClosedMarkets([...ids]);
      } catch (e) {
        return finish('aborted', `getClosedMarkets failed: ${e?.message ?? e}`);
      }
    }

    const rows = [];
    const tally = { scored: 0, voided: 0, open: 0, awaiting: 0, errors: 0, exclusionsResolved: 0 };
    for (const c of work) {
      let result;
      try {
        result = scoreSignal(c.kind, c.payload, markets);
      } catch (e) {
        tally.errors++;
        deps.log('[score] SCORING FAILED', `${c.kind}|${c.signalId}@${c.eventSeq}`, e?.message ?? String(e));
        continue;
      }
      if (result.status === 'open') {
        tally.open++;
        if (awaitingResolution(c.legIds.map((id) => markets.get(id)), nowMs)) tally.awaiting++;
        continue;
      }
      const item = { kind: c.kind, signalId: c.signalId, basis: c.basis, eventSeq: c.eventSeq, result };
      if (c.exclusion) {
        Object.assign(item, { status: 'excluded', reason: c.exclusion.reason, supersedes: c.exclusion.id });
        tally.exclusionsResolved++;
      } else if (result.status === 'scored') tally.scored++;
      else tally.voided++;
      rows.push(item);
    }

    if (rows.length) {
      try {
        await deps.store.insertScores(rows);
      } catch (e) {
        return finish('aborted', `insertScores failed: ${e?.message ?? e}`);
      }
    }
    for (const k of Object.keys(tally)) s[k] += tally[k];
    processed += slice.length;
    s.slices++;
  }
  return finish('complete');
}
