// lib/score-run.mjs — one scoring run (hourly /api/score), pure of I/O (deps injected).
//
// deps = { store: { readLiveScores, insertScores, insertDisplays?, backfillDisplays?,
//                   readUnscoredLegs + readSignalLogsFor (settled-first)  |  readUnscoredSignalLogs (whole-log) },
//          ingest: { getClosedMarkets }, log, onScored? }
// onScored (alerts, plan 6.2): called after each slice's insert with the rows THIS run inserted ({ id, kind, signalId,
// basis, status, pnl, won, resolutionSha256, title }); the route evaluates the `scored` alert rules on them after the
// run. A throw inside it is logged and never stops the scoring.
//
// Live scores are read first; the log read then skips every signal that already has a final row
// (lib/record-store.mjs finalSignalIds), so the read grows with the open signals, not the whole log.
// SETTLED-FIRST (perf 2.8; the route's path): before any event is read, readUnscoredLegs gives every unscored anchored
// signal's leg market ids (from its anchor event, a light projection) and gamma is asked once for all of them
// (getClosedMarkets, in PREFETCH_IDS batches from the hourly rotation offset, the budget checked before each). Events
// are then read (readSignalLogsFor) ONLY for the signals that can produce a row this run (chooseSettled): every leg
// settled, or a live pending row (a pre-resolution exclusion; an inherited exclusion is written even while open), or
// leg ids unknown (malformed: read so its error is reported as before), or the dev probe fixture (logged as before).
// A signal with an open leg scores 'open' and writes nothing whatever event is chosen, so skipping it changes no row;
// it is counted in `open` / `awaiting` as before, and in prefilter.skippedOpen. Signals whose legs the prefetch did
// not reach (budget) are prefilter.deferred and count in `remaining`. The slices reuse the prefetched markets and fetch
// only ids not asked yet. Without readUnscoredLegs (whole-log store) every unscored signal's events are read.
//
// For each signal log: basis 'qualified' = its first counted opened/resized event (events in seq order); if none,
// basis 'anchor' = the event at its anchor seq (the "not counted" record). Keys already live are skipped, except a
// pre-resolution exclusion (live status 'excluded', pnl null, no legs): once all legs are final it gets a superseding
// 'excluded' row (same reason) carrying the would-be score (spec §7, controller ruling R3).
// Exclusion is per SIGNAL, not per basis: if the signal's live row under the other basis is 'excluded' (an anchor-basis
// exclusion written before the signal qualified), the row written for this basis is 'excluded' with the same reason:
// the would-be score once settled, or at once the pre-resolution form (legs [], empty-legs hash, no money) if open.
// A signal with events but no qualifying event and no anchor row is an error (D20), never a silent skip.
// The dev schema-probe fixture edge (lib/probe-fixtures.mjs) is skipped by exact id and logged (R14).
// Candidates are ordered DUE first (expected end <= now, or unknown), then not-due; each group is walked from a
// stateless hourly rotation offset (no starvation behind permanently-open signals). Not-due ones are never skipped
// (gamma endDate is not resolution time; markets close early), only ordered last. Capped at maxSignals, in slices of SLICE: per slice one getClosedMarkets (deduped ids) -> score -> insert, then
// the budget is checked before the next slice, so progress persists every run. Over budget after >= 1 slice =>
// 'complete' with `remaining` > 0; over budget with zero slices => 'aborted' / 'budget_no_progress'.
// A gamma or DB error => 'aborted', nothing further written (earlier slices stay). Malformed payloads (incl. a leg
// with no marketId) count in `errors`; the route answers 503 when errors > 0 (valid rows are still written).
// Display rows (ruling R10, migration 0024; only when the store has insertDisplays): right after each slice's insert,
// one display row per score row THIS run inserted (built from the scored payload + the row's legs); then, if the run
// finished its slices with >= DISPLAY_RESERVE_MS of budget left, up to BACKFILL_LIMIT older scores without one are
// filled (self-healing). A missing display table is logged loudly and reported as displays.status 'table_missing'
// (scoring is unaffected); any other display error counts in `errors` (503) and never stops the scoring.
import { qualifyingEvent, scoreSignal, awaitingResolution, legState } from '../core/record/score.js';
import { EMPTY_LEGS_SHA256 } from './record-supersede.mjs';
import { isProbeFixture } from './probe-fixtures.mjs';
import { buildDisplay } from './record-display.mjs';

export const SLICE = 200;
export const PREFETCH_IDS = 1000; // leg ids per settled-first prefetch call (getClosedMarkets batches them by 50)
export const DISPLAY_RESERVE_MS = 10_000; // the back-fill (~1-3 s measured) runs only with this much budget left
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const keyOf = (kind, signalId, basis) => `${kind}|${signalId}|${basis}`;
const marketIdOf = (v) => {
  if (v == null || v === '') throw new Error('leg has no marketId');
  return String(v);
};
const legIdsOf = (kind, payload) => (kind === 'calibration'
  ? [marketIdOf(payload.marketId)]
  : payload.legs.map((l) => marketIdOf(l.marketId)));
const isPendingExclusion = (live) => live.status === 'excluded' && live.pnl == null && live.legCount === 0;
const OTHER_BASIS = { qualified: 'anchor', anchor: 'qualified' };

/** Expected end <= now, or unknown. Calibration: endDate; edge: computedAt + daysToResolution days (null => due).
 *  Exported for tests. @param {string} kind @param {any} payload @param {number} nowMs */
export function isDue(kind, payload, nowMs) {
  let end;
  if (kind === 'calibration') end = Date.parse(payload?.endDate);
  else {
    const d = payload?.daysToResolution;
    end = d == null || !Number.isFinite(Number(d)) ? NaN : Date.parse(payload?.computedAt) + Number(d) * DAY_MS;
  }
  return !Number.isFinite(end) || end <= nowMs;
}

/** Candidates in log order. Exported for tests. */
export function selectCandidates(logs, live) {
  const out = [];
  let errors = 0;
  const bad = [];
  const fixtures = [];
  for (const lg of logs) {
    if (isProbeFixture(lg.kind, lg.signalId)) { fixtures.push(`${lg.kind}|${lg.signalId}`); continue; } // R14
    const events = [...lg.events].sort((a, b) => a.seq - b.seq); // lower seq wins among duplicate opened events
    let basis = 'qualified';
    let ev = qualifyingEvent(events);
    if (!ev) {
      if (lg.anchorSeq == null) {
        errors++; bad.push(`${lg.kind}|${lg.signalId}: events but no qualifying event and no anchor row (D20)`); continue;
      }
      basis = 'anchor';
      ev = events.find((e) => e.seq === lg.anchorSeq) ?? null;
      if (!ev) { errors++; bad.push(`${lg.kind}|${lg.signalId}: anchor seq ${lg.anchorSeq} has no event`); continue; }
    }
    const l = live.get(keyOf(lg.kind, lg.signalId, basis));
    if (l && !isPendingExclusion(l)) continue;
    const other = l ? null : live.get(keyOf(lg.kind, lg.signalId, OTHER_BASIS[basis]));
    const inherited = other?.status === 'excluded' ? { reason: other.reason, fromId: other.id } : null;
    out.push({ kind: lg.kind, signalId: lg.signalId, basis, eventSeq: ev.seq, payload: ev.payload, exclusion: l ?? null, inherited });
  }
  return { candidates: out, errors, bad, fixtures };
}

/**
 * Settled-first choice (pure): which unscored signals' events must be read this run. `legs` = readUnscoredLegs output;
 * `asked` = every market id gamma was asked for (getClosedMarkets returns closed markets only: asked + absent = open).
 * @param {{kind:string, signalId:string, legIds:string[]|null}[]} legs @param {Map<string, any>} live
 * @param {Map<string, any>} markets @param {Set<string>} asked @param {number} nowMs
 * @returns {{chosen:Set<string>, skippedOpen:number, awaiting:number, deferred:number}} chosen = `kind|signalId` keys
 */
export function chooseSettled(legs, live, markets, asked, nowMs) {
  const withLive = new Set([...live.keys()].map((k) => k.slice(0, k.lastIndexOf('|'))));
  const chosen = new Set();
  let skippedOpen = 0, awaiting = 0, deferred = 0;
  for (const g of legs) {
    const key = `${g.kind}|${g.signalId}`;
    if (g.legIds == null || withLive.has(key) || isProbeFixture(g.kind, g.signalId)) { chosen.add(key); continue; }
    if (!g.legIds.every((id) => asked.has(id))) { deferred++; continue; }
    const ms = g.legIds.map((id) => markets.get(id));
    if (ms.every((m) => legState(m).state !== 'open')) { chosen.add(key); continue; }
    skippedOpen++;
    if (awaitingResolution(ms, nowMs)) awaiting++;
  }
  return { chosen, skippedOpen, awaiting, deferred };
}

/** The rows insertScores reported as inserted, joined back to their items (for the alerts hook). Exported for tests. */
export function insertedScores(items, inserted, payloadOf = new WeakMap()) {
  const k = (kind, signalId, basis, seq, sup) => `${kind}|${signalId}|${basis}|${seq}|${sup ?? ''}`;
  const byKey = new Map(items.map((it) => [k(it.kind, it.signalId, it.basis, it.eventSeq, it.supersedes ?? null), it]));
  const out = [];
  for (const r of Array.isArray(inserted) ? inserted : []) {
    const it = byKey.get(k(r.kind, r.signal_id, r.basis, r.event_seq, r.supersedes));
    if (!it) continue;
    const p = payloadOf.get(it) ?? {};
    out.push({
      id: r.id, kind: it.kind, signalId: it.signalId, basis: it.basis, status: it.status ?? it.result.status,
      pnl: it.result.pnl ?? null, won: it.result.won ?? null, resolutionSha256: it.result.resolutionSha256 ?? null,
      title: (it.kind === 'calibration' ? p.question : p.eventTitle ?? p.legs?.[0]?.question) ?? null,
    });
  }
  return out;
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
 *   awaiting:number, remaining:number, errors:number, exclusionsResolved:number, exclusionsCarried:number, slices:number, ms:number, reason?:string}>}
 */
export async function runScore(deps, { now, budgetMs, maxSignals = 2000, clock = Date.now }) {
  const t0 = clock();
  const elapsed = () => clock() - t0;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const s = { candidates: 0, scored: 0, voided: 0, open: 0, awaiting: 0, remaining: 0, errors: 0, exclusionsResolved: 0, exclusionsCarried: 0, slices: 0 };
  const displaysOn = typeof deps.store.insertDisplays === 'function';
  if (displaysOn) s.displays = { status: 'ok', written: 0, backfilled: 0, missingBefore: null };
  const payloadOf = new WeakMap(); // score item -> the scored payload (kept off the item: insertScores gets items as before)
  const displayFailed = (where, e) => {
    if (e?.displayMissing) {
      if (s.displays.status !== 'table_missing') deps.log('[score] DISPLAY TABLE MISSING (apply migration 0024)', e?.message ?? String(e));
      s.displays.status = 'table_missing';
      return;
    }
    s.errors++;
    s.displays.status = 'error';
    deps.log(`[score] DISPLAY ${where} FAILED`, e?.message ?? String(e));
  };
  const writeDisplays = async (items, inserted) => {
    if (!displaysOn || s.displays.status === 'table_missing' || !Array.isArray(inserted) || !inserted.length) return;
    const k = (kind, signalId, basis, seq, sup) => `${kind}|${signalId}|${basis}|${seq}|${sup ?? ''}`;
    const byKey = new Map(items.map((it) => [k(it.kind, it.signalId, it.basis, it.eventSeq, it.supersedes ?? null), it]));
    const rows = [];
    for (const r of inserted) {
      const it = byKey.get(k(r.kind, r.signal_id, r.basis, r.event_seq, r.supersedes));
      if (!it) continue; // not ours (cannot happen: insertScores returns this call's rows); the back-fill covers it
      rows.push({ score_id: r.id, display: buildDisplay({ kind: it.kind, legs: it.result.legs }, payloadOf.get(it)) });
    }
    try {
      s.displays.written += await deps.store.insertDisplays(rows);
    } catch (e) {
      displayFailed('WRITE', e);
    }
  };
  const backfill = async () => {
    if (!displaysOn || typeof deps.store.backfillDisplays !== 'function' || s.displays.status === 'table_missing') return;
    if (elapsed() > budgetMs - DISPLAY_RESERVE_MS) { s.displays.status = s.displays.status === 'ok' ? 'backfill_skipped_budget' : s.displays.status; return; }
    try {
      const r = await deps.store.backfillDisplays();
      s.displays.backfilled = r.filled;
      s.displays.missingBefore = r.missing;
    } catch (e) {
      displayFailed('BACKFILL', e);
    }
  };
  let processed = 0;
  const finish = (status, reason) => {
    s.remaining = s.candidates - processed - (s.prefilter?.skippedOpen ?? 0);
    const out = { status, ...s, ms: elapsed(), ...(reason ? { reason } : {}) };
    deps.log(status === 'aborted' ? '[score] aborted' : '[score]', JSON.stringify(out));
    return out;
  };

  const step = Math.max(1, Math.min(SLICE, maxSignals));
  const settledFirst = typeof deps.store.readUnscoredLegs === 'function';
  const known = new Map(); // settled-first: every market gamma returned so far
  const asked = new Set(); // settled-first: every id gamma was asked for
  const ask = async (ids) => {
    const got = await deps.ingest.getClosedMarkets(ids);
    for (const [id, m] of got) known.set(id, m);
    for (const id of ids) asked.add(id);
  };
  let logs, live, legs;
  try {
    live = await deps.store.readLiveScores();
    if (settledFirst) legs = await deps.store.readUnscoredLegs(live);
    else logs = await deps.store.readUnscoredSignalLogs(live);
  } catch (e) {
    return finish('aborted', `store read failed: ${e?.message ?? e}`);
  }
  if (settledFirst) {
    // one gamma pass over every unscored signal's legs, from the rotation offset (no starvation behind a budget stop)
    const off = rotationOffset(nowMs, legs.length, step);
    let batch = new Set();
    const flush = async () => { if (batch.size) await ask([...batch]); batch = new Set(); };
    try {
      for (let i = 0; i < legs.length; i++) {
        const g = legs[(off + i) % legs.length];
        if (g.legIds == null) continue;
        for (const id of g.legIds) if (!asked.has(id)) batch.add(id);
        if (batch.size >= PREFETCH_IDS) {
          if (elapsed() > budgetMs) { batch = new Set(); break; }
          await flush();
        }
      }
      if (elapsed() <= budgetMs) await flush();
    } catch (e) {
      return finish('aborted', `getClosedMarkets failed: ${e?.message ?? e}`);
    }
    const pick = chooseSettled(legs, live, known, asked, nowMs);
    s.prefilter = { unscored: legs.length, chosen: pick.chosen.size, skippedOpen: pick.skippedOpen, deferred: pick.deferred };
    s.open += pick.skippedOpen;
    s.awaiting += pick.awaiting;
    try {
      logs = await deps.store.readSignalLogsFor(live, pick.chosen);
    } catch (e) {
      return finish('aborted', `store read failed: ${e?.message ?? e}`);
    }
  }
  const sel = selectCandidates(logs, live);
  for (const b of sel.bad) deps.log('[score] SIGNAL SKIPPED', b);
  for (const f of sel.fixtures) deps.log('[score] test fixture skipped', f);
  s.errors += sel.errors;
  const all = sel.candidates;
  s.candidates = all.length + (s.prefilter ? s.prefilter.skippedOpen + s.prefilter.deferred : 0);

  const cap = Math.max(0, Math.min(maxSignals, all.length));
  const rotated = (xs) => {
    const off = rotationOffset(nowMs, xs.length, step);
    return xs.map((_, i) => xs[(off + i) % xs.length]);
  };
  const due = all.filter((c) => isDue(c.kind, c.payload, nowMs));
  const notDue = all.filter((c) => !isDue(c.kind, c.payload, nowMs));
  const batch = [...rotated(due), ...rotated(notDue)].slice(0, cap);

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
        if (settledFirst) {
          const need = [...ids].filter((id) => !asked.has(id));
          if (need.length) await ask(need);
          markets = known;
        } else markets = await deps.ingest.getClosedMarkets([...ids]);
      } catch (e) {
        return finish('aborted', `getClosedMarkets failed: ${e?.message ?? e}`);
      }
    }

    const rows = [];
    const tally = { scored: 0, voided: 0, open: 0, awaiting: 0, errors: 0, exclusionsResolved: 0, exclusionsCarried: 0 };
    for (const c of work) {
      let result;
      try {
        result = scoreSignal(c.kind, c.payload, markets);
      } catch (e) {
        tally.errors++;
        deps.log('[score] SCORING FAILED', `${c.kind}|${c.signalId}@${c.eventSeq}`, e?.message ?? String(e));
        continue;
      }
      if (result.status === 'open' && c.inherited) {
        // the signal is excluded: its row for this basis is written now in the pre-resolution form (money null)
        const carried = { kind: c.kind, signalId: c.signalId, basis: c.basis, eventSeq: c.eventSeq,
          result: { status: 'void', legs: [], resolutionSha256: EMPTY_LEGS_SHA256 }, status: 'excluded', reason: c.inherited.reason };
        payloadOf.set(carried, c.payload);
        rows.push(carried);
        tally.exclusionsCarried++;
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
      } else if (c.inherited) {
        Object.assign(item, { status: 'excluded', reason: c.inherited.reason });
        tally.exclusionsCarried++;
      } else if (result.status === 'scored') tally.scored++;
      else tally.voided++;
      payloadOf.set(item, c.payload);
      rows.push(item);
    }

    if (rows.length) {
      let inserted;
      try {
        inserted = await deps.store.insertScores(rows);
      } catch (e) {
        return finish('aborted', `insertScores failed: ${e?.message ?? e}`);
      }
      await writeDisplays(rows, inserted);
      if (typeof deps.onScored === 'function') {
        try {
          deps.onScored(insertedScores(rows, inserted, payloadOf));
        } catch (e) {
          deps.log('[score] ALERT HOOK FAILED', e?.message ?? String(e));
        }
      }
    }
    for (const k of Object.keys(tally)) s[k] += tally[k];
    processed += slice.length;
    s.slices++;
  }
  await backfill();
  return finish('complete');
}
