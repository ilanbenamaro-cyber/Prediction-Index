// lib/score-run.mjs — one scoring run (hourly /api/score), pure of I/O (deps injected).
//
// deps = { store: { readSignalLogs, readLiveScores, insertScores }, ingest: { getClosedMarkets }, log }
//
// For each signal log: basis 'qualified' = its first counted opened/resized event (events in seq order); if none,
// basis 'anchor' = the event at its anchor seq (the "not counted" record). Keys already live are skipped, except a
// pre-resolution exclusion (live status 'excluded', pnl null, no legs): once all legs are final it gets a superseding
// 'excluded' row (same reason) carrying the would-be score (spec §7, controller ruling R3).
// One getClosedMarkets call per run (deduped ids). Non-open results are inserted insert-once.
// Bounded: at most maxSignals candidates per run, and a soft time budget; the rest waits for the next run
// (`remaining` > 0, status still 'complete'). A gamma or DB error => 'aborted', nothing further written.
import { qualifyingEvent, scoreSignal, awaitingResolution } from '../core/record/score.js';

const keyOf = (kind, signalId, basis) => `${kind}|${signalId}|${basis}`;
const legIdsOf = (kind, payload) => (kind === 'calibration'
  ? [String(payload.marketId)]
  : payload.legs.map((l) => String(l.marketId)));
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

/**
 * @param {any} deps
 * @param {{now:number|Date, budgetMs:number, maxSignals?:number, clock?:() => number}} opts
 * @returns {Promise<{status:'complete'|'aborted', candidates:number, scored:number, voided:number, open:number,
 *   awaiting:number, remaining:number, errors:number, exclusionsResolved:number, ms:number, reason?:string}>}
 */
export async function runScore(deps, { now, budgetMs, maxSignals = 2000, clock = Date.now }) {
  const t0 = clock();
  const elapsed = () => clock() - t0;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const s = { candidates: 0, scored: 0, voided: 0, open: 0, awaiting: 0, remaining: 0, errors: 0, exclusionsResolved: 0 };
  const abort = (reason) => {
    const out = { status: 'aborted', ...s, ms: elapsed(), reason };
    deps.log('[score] aborted', JSON.stringify(out));
    return out;
  };
  const done = () => {
    const out = { status: 'complete', ...s, ms: elapsed() };
    deps.log('[score]', JSON.stringify(out));
    return out;
  };

  let logs, live;
  try {
    [logs, live] = await Promise.all([deps.store.readSignalLogs(), deps.store.readLiveScores()]);
  } catch (e) {
    return abort(`store read failed: ${e?.message ?? e}`);
  }
  const sel = selectCandidates(logs, live);
  for (const b of sel.bad) deps.log('[score] SIGNAL SKIPPED', b);
  s.errors += sel.errors;
  s.candidates = sel.candidates.length;
  if (elapsed() > budgetMs) { s.remaining = s.candidates; return done(); }

  const batch = sel.candidates.slice(0, Math.max(0, maxSignals));
  s.remaining = s.candidates - batch.length;

  const work = [];
  const ids = new Set();
  for (const c of batch) {
    try {
      const legIds = legIdsOf(c.kind, c.payload);
      for (const id of legIds) ids.add(id);
      work.push({ ...c, legIds });
    } catch (e) {
      s.errors++;
      deps.log('[score] MALFORMED PAYLOAD', `${c.kind}|${c.signalId}@${c.eventSeq}`, e?.message ?? String(e));
    }
  }
  if (!work.length) return done();

  let markets;
  try {
    markets = await deps.ingest.getClosedMarkets([...ids]);
  } catch (e) {
    return abort(`getClosedMarkets failed: ${e?.message ?? e}`);
  }
  if (elapsed() > budgetMs) { s.remaining = s.candidates; return done(); }

  const rows = [];
  for (const c of work) {
    let result;
    try {
      result = scoreSignal(c.kind, c.payload, markets);
    } catch (e) {
      s.errors++;
      deps.log('[score] SCORING FAILED', `${c.kind}|${c.signalId}@${c.eventSeq}`, e?.message ?? String(e));
      continue;
    }
    if (result.status === 'open') {
      s.open++;
      if (awaitingResolution(c.legIds.map((id) => markets.get(id)), nowMs)) s.awaiting++;
      continue;
    }
    const item = { kind: c.kind, signalId: c.signalId, basis: c.basis, eventSeq: c.eventSeq, result };
    if (c.exclusion) {
      Object.assign(item, { status: 'excluded', reason: c.exclusion.reason, supersedes: c.exclusion.id });
      s.exclusionsResolved++;
    } else if (result.status === 'scored') s.scored++;
    else s.voided++;
    rows.push(item);
  }

  if (rows.length) {
    try {
      await deps.store.insertScores(rows);
    } catch (e) {
      return abort(`insertScores failed: ${e?.message ?? e}`);
    }
  }
  return done();
}
