// lib/plausibility.mjs — the plausibility monitor's rules (R1–R16), as PURE functions.
//
// Rules and thresholds are the ones approved on 2026-12-01 in
// notes/2026-12-plausibility-monitor-rules-review.md, grounded in the read-only survey
// (scripts/dry/survey-plausibility.mjs). No I/O here: scripts/gates/verify-plausibility.mjs loads the rows
// and calls evaluatePlausibility(); test/plausibility.test.js covers every rule hermetically.
//
// Severity: RED = the served number or the pipeline is wrong now (the gate exits 1).
//           AMBER = degrading, fix within days. INFO = census only (browse records, which
//           serve-time recompute already protects; see lib/decide-cache-action.mjs).
//
// Input world: { env: 'prod'|'dev', now: ms, markets[], latest[] (market_latest rows),
//   history[] (market_history rows), cronRuns[] (cron_runs rows), watchedSince: { id: ms },
//   calibration (prod): { binsBuiltAt, newestProcessedAt } | null (null = no bins row) }.
// R16 (PR 1.6, prod-only like R1–R6) is the calibration-refresh heartbeat: the same 30 h rule as verify-calibration
// (lib/calibration-age.mjs), so a stalled refresh is RED in both gates.
// Output: findings[] — { rule, severity, id?, slot?, detail }.

import { checkCalibrationAge, GATE_MAX_AGE_H } from './calibration-age.mjs';
import { HOSTED_VERCEL } from './freshness-schedule.mjs';

const H = 3600e3;

/** Approved thresholds. Re-survey before tuning (they come from 7 watched markets). */
export const T = Object.freeze({
  // R1: newest genuine ledger row older than this → RED. = the hosted snapshot schedule's stale threshold (max gap
  // between the 02:00 and 18:00 UTC runs, 16 h, + 1 h jitter = 17 h); 14 h fired every day between ≈ 16:00 and 18:00 UTC.
  HEARTBEAT_H: HOSTED_VERCEL.threshold_hours,
  LEDGER_WINDOW_H: 72,      // R2/R3/R4/R14: only recent events report (older ones are history)
  SLOT_GRACE_MIN: 30,       // a 02/18 slot is owed once this long has passed since it began
  ORPHAN_MIN: 10,           // R3: status='started' older than this (≥2× maxDuration; p99 run 16s)
  FAIL_STREAK: 3,           // R4: same market failing this many consecutive runs → RED
  BACKFILL_RUNS: 4,         // R5: retried in each of the last N runs while failed/pending
  CLOCK_H: 20,              // R6: newest cron row (or watched-since) older than this → RED
  COVERAGE_DAYS: 7,         // R6: trailing coverage window
  COVERAGE_MAX_MISSING: 2,  // R6: more missing slots than this → AMBER
  PAST_END_DAYS: 3,         // R8
  WITNESS_FIX_VERSION: '1.12.0', // R9: last-trade witness guard landed here
  SUM_LO: 0.8, SUM_HI: 1.2, // R12
  SPREAD_MAX: 0.25,         // R13
  JUMP_MAX: 0.30,           // R14
  JUMP_GAP_H: 24,           // R14: only moves between slots at most this far apart
  FROZEN_SLOTS: 6,          // R15: more identical trailing cron values than this → AMBER
  CAL_AGE_H: GATE_MAX_AGE_H, // R16: latest bins built_at or newest ledger processed_at older than this → RED
});

const SLOTS = [2, 18];
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const slotKey = (date, hour) => `${date}/${hour}`;
const slotMs = (h) => Date.parse(`${h.snapshot_date}T00:00:00Z`) + h.snapshot_hour * H;
const runSlotMs = (r) => Date.parse(`${r.run_date}T00:00:00Z`) + r.snapshot_hour * H;

/** semver a < b */
export function versionLt(a, b) {
  const pa = String(a ?? '0').split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0); }
  return false;
}

/** Every 02/18 UTC slot start in [fromMs, toMs] that is owed by `now` (grace elapsed). */
function owedSlots(fromMs, toMs, now) {
  const out = [];
  const grace = T.SLOT_GRACE_MIN * 60e3;
  for (let t = Math.ceil(fromMs / H) * H; t <= toMs; t += H) {
    const d = new Date(t);
    if (!SLOTS.includes(d.getUTCHours())) continue;
    if (t + grace > now) continue;
    out.push({ t, key: slotKey(d.toISOString().slice(0, 10), d.getUTCHours()) });
  }
  return out;
}

const twoSided = (L) => {
  const bid = num(L.best_bid), ask = num(L.best_ask);
  return finite(bid) && finite(ask) && bid > 0 && ask < 1 && ask >= bid;
};

export function evaluatePlausibility(world) {
  const { env, now, markets = [], latest = [], history = [], cronRuns = [], watchedSince = {} } = world;
  const F = [];
  const add = (rule, severity, detail, extra = {}) => F.push({ rule, severity, ...extra, detail });
  const watched = new Set(Object.keys(watchedSince));
  const mById = Object.fromEntries(markets.map((m) => [m.id, m]));
  const latestBy = Object.fromEntries(latest.map((r) => [r.market_id, r]));
  const histBy = {};
  for (const h of history) (histBy[h.market_id] ||= []).push(h);
  for (const k in histBy) histBy[k].sort((a, b) => slotMs(a) - slotMs(b));
  const cronOf = (id) => (histBy[id] || []).filter((h) => h.source === 'cron');
  const isResolved = (id) => mById[id]?.resolution_status === 'resolved' || latestBy[id]?.lifecycle_state === 'RESOLVED';
  const windowStart = now - T.LEDGER_WINDOW_H * H;

  // ================= pipeline health (prod only: dev has no cron) =================
  if (env === 'prod') {
    const genuine = cronRuns.filter((r) => r.run_date > '2000-01-01')
      .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));

    // R1 — heartbeat / META
    if (!genuine.length) {
      add('R1', 'RED', 'cron_runs has no genuine rows: the ledger (the watcher) is broken or never ran');
    } else {
      const ageH = (now - Date.parse(genuine.at(-1).started_at)) / H;
      if (ageH > T.HEARTBEAT_H) add('R1', 'RED', `newest ledger row is ${ageH.toFixed(1)}h old (> ${T.HEARTBEAT_H}h): cron has stopped`);
    }

    if (genuine.length) {
      // R2 — missed slots in the window
      const have = new Set(genuine.map((r) => slotKey(r.run_date, r.snapshot_hour)));
      const from = Math.max(windowStart, Date.parse(genuine[0].started_at) - H);
      for (const s of owedSlots(from, now, now)) {
        if (!have.has(s.key)) add('R2', 'RED', `no ledger row for slot ${s.key}: the run never started`, { slot: s.key });
      }

      // R3 — orphaned runs in the window
      const histSlots = new Set(history.map((h) => slotKey(h.snapshot_date, h.snapshot_hour)));
      for (const r of genuine) {
        if (r.status !== 'started') continue;
        const started = Date.parse(r.started_at);
        if (started < windowStart || now - started <= T.ORPHAN_MIN * 60e3) continue;
        const key = slotKey(r.run_date, r.snapshot_hour);
        const landed = histSlots.has(key);
        add('R3', landed ? 'AMBER' : 'RED',
          landed ? `run #${r.id} (${key}) never completed, but its history rows landed: ledger update failed only`
            : `run #${r.id} (${key}) never completed and its history rows are missing: hard-killed run`,
          { slot: key, run: r.id });
      }

      // R4 — truncated / failed runs in the window; consecutive per-market failure streaks
      const recent = genuine.filter((r) => Date.parse(r.started_at) >= windowStart);
      for (const r of recent) {
        const fails = Array.isArray(r.failures) ? r.failures : [];
        if (r.status === 'truncated' || r.failed > 0 || fails.length) {
          add('R4', 'AMBER', `run #${r.id} (${slotKey(r.run_date, r.snapshot_hour)}) status=${r.status}, failed=${r.failed}: ${fails.map((f) => `${f.id}: ${f.error}`).join('; ')}`,
            { slot: slotKey(r.run_date, r.snapshot_hour), run: r.id });
        }
      }
      const streak = {}, best = {};
      for (const r of recent) {
        const ids = new Set((r.failures || []).map((f) => f.id));
        for (const id of Object.keys(streak)) if (!ids.has(id)) streak[id] = 0;
        for (const id of ids) { streak[id] = (streak[id] || 0) + 1; best[id] = Math.max(best[id] || 0, streak[id]); }
      }
      for (const [id, n] of Object.entries(best)) {
        if (n >= T.FAIL_STREAK) add('R4', 'RED', `${id} failed ${n} consecutive runs`, { id });
      }

      // R5 — backfill stuck across the last N runs
      const lastN = genuine.slice(-T.BACKFILL_RUNS);
      if (lastN.length === T.BACKFILL_RUNS) {
        for (const id of watched) {
          const st = mById[id]?.backfill_status;
          if (st !== 'failed' && st !== 'pending') continue;
          if (lastN.every((r) => (r.backfill_retried || []).includes(id))) {
            add('R5', 'AMBER', `${id} backfill_status=${st}, retried in each of the last ${T.BACKFILL_RUNS} runs`, { id });
          }
        }
      }
    }

    // R6 — S5 cron-clock with the watched-since gate, plus trailing coverage
    for (const id of watched) {
      if (isResolved(id)) continue;
      const rows = cronOf(id);
      const since = watchedSince[id];
      const newest = rows.length ? slotMs(rows.at(-1)) : -Infinity;
      const ageH = (now - Math.max(newest, since)) / H;
      if (ageH > T.CLOCK_H) {
        add('R6', 'RED', `${id}: newest cron history row is ${rows.length ? ageH.toFixed(1) + 'h old' : 'absent'} (> ${T.CLOCK_H}h)`, { id });
      }
      const have = new Set(rows.map((h) => slotKey(h.snapshot_date, h.snapshot_hour)));
      const from = Math.max(now - T.COVERAGE_DAYS * 24 * H, since);
      const missing = owedSlots(from, now, now).filter((s) => !have.has(s.key)).map((s) => s.key);
      if (missing.length > T.COVERAGE_MAX_MISSING) {
        add('R6', 'AMBER', `${id}: ${missing.length} slots missing in the last ${T.COVERAGE_DAYS} days (${missing.slice(-5).join(', ')})`, { id });
      }
    }
  }

  // R16 — calibration refresh heartbeat (prod only: the refresh is a prod cron). Not loaded = RED (fail loud).
  if (env === 'prod') {
    const c = world.calibration;
    if (c === undefined) add('R16', 'RED', 'calibration freshness was not loaded: the monitor cannot see the refresh');
    else if (c === null) add('R16', 'RED', 'calibration_bins has no row: the calibration refresh never built bins');
    else {
      for (const f of checkCalibrationAge({ binsBuiltAt: c.binsBuiltAt, newestProcessedAt: c.newestProcessedAt, now, maxH: T.CAL_AGE_H }).failures) {
        add('R16', 'RED', f.replace(/^age: /, 'calibration '));
      }
    }
  }

  // ================= lifecycle =================
  // R7 — S8 stuck transition (same-DB join)
  const LC = { open: 'OPEN', closed_pending: 'CLOSED_PENDING', resolved: 'RESOLVED' };
  for (const m of markets) {
    const lr = latestBy[m.id];
    if (!lr) continue;
    if (LC[m.resolution_status] !== lr.lifecycle_state) {
      add('R7', watched.has(m.id) ? 'RED' : 'AMBER',
        `${m.id}: markets.resolution_status=${m.resolution_status} but latest snapshot is ${lr.lifecycle_state} (fetched ${lr.fetched_at})`, { id: m.id });
    }
  }

  // R8 — watched OPEN past its stated end
  for (const id of watched) {
    const lr = latestBy[id];
    if (lr?.lifecycle_state !== 'OPEN') continue;
    const t = Date.parse(mById[id]?.config?.resolves ?? '');
    if (!Number.isFinite(t)) continue;
    const days = (now - t) / (24 * H);
    if (days > T.PAST_END_DAYS) add('R8', 'AMBER', `${id}: still OPEN ${days.toFixed(1)} days past its end date`, { id });
  }

  // ================= value plausibility (watched latest; browse → INFO census) =================
  const info = { R9: new Set(), R10: new Set() };
  let infoLegs = { R9: 0, R10: 0 };
  for (const r of latest) {
    const s = r.record?.snapshot;
    if (!s) continue;
    const id = r.market_id;
    const w = watched.has(id);
    const legs = Array.isArray(s.raw_inputs) ? s.raw_inputs : [];

    // R9 / R10 — fabrication residue and witness violations
    let r9 = 0, r10 = 0, wide = [];
    for (const L of legs) {
      const mid = num(L.midpoint), src = L.midpoint_source;
      const ts = twoSided(L);
      if (src === 'clob_midpoint' && mid === 0.5 && !ts) { r9++; continue; }
      if (src === 'last_trade' && mid === 0.5 && versionLt(r.methodology_version, T.WITNESS_FIX_VERSION)) { r9++; continue; }
      if (src === 'clob_midpoint' && !ts) { r10++; continue; }
      if (src === 'clob_midpoint' && ts && num(L.best_ask) - num(L.best_bid) > T.SPREAD_MAX + 1e-12) {
        wide.push(+(num(L.best_ask) - num(L.best_bid)).toFixed(4));
      }
    }
    if (!w) {
      if (r9) { info.R9.add(id); infoLegs.R9 += r9; }
      if (r10) { info.R10.add(id); infoLegs.R10 += r10; }
      continue;
    }
    if (r9) add('R9', 'RED', `${id}: ${r9} leg(s) at exactly 0.5 with no witness (fabricated CLOB value)`, { id });
    if (r10) add('R10', 'RED', `${id}: ${r10} midpoint leg(s) without a two-sided book`, { id });
    // R13 — wide "live" book
    if (wide.length) add('R13', 'AMBER', `${id}: midpoint priced over spread(s) ${wide.join(', ')} (> ${T.SPREAD_MAX})`, { id });

    const d = s.derived || {};
    // R11 — range; binary identity. undefined = key omitted by design (D15), not a violation.
    const vals = [];
    for (const f of ['probability', 'probability_no', 'dominant_prob']) if (f in d) vals.push([f, d[f]]);
    (d.outcomes || []).forEach((o, i) => vals.push([`outcomes[${i}].probability`, o.probability]));
    (d.markets || []).forEach((k, i) => vals.push([`markets[${i}].adjusted_prob`, k.adjusted_prob]));
    const bad = vals.filter(([, v]) => v !== null && v !== undefined && (!finite(v) || v < -1e-9 || v > 1 + 1e-9));
    if (bad.length) add('R11', 'RED', `${id}: served value(s) outside [0,1] or non-finite: ${bad.map(([f, v]) => `${f}=${v}`).join(', ')}`, { id });
    const kind = mById[id]?.kind ?? d.kind;
    if (kind === 'binary' && finite(d.probability) && finite(d.probability_no) && Math.abs(d.probability + d.probability_no - 1) > 1e-6) {
      add('R11', 'RED', `${id}: probability + probability_no = ${d.probability + d.probability_no}`, { id });
    }
    // R12 — de-vig applied on an implausible raw sum
    if (kind === 'categorical' && Array.isArray(d.outcomes) && d.outcomes.length) {
      const rawSum = d.outcomes.reduce((t, o) => t + (num(o.raw_probability) ?? 0), 0);
      const devig = d.outcomes.some((o) => finite(o.probability) && finite(o.raw_probability) && Math.abs(o.probability - o.raw_probability) > 1e-9);
      if (devig && (rawSum < T.SUM_LO || rawSum > T.SUM_HI)) {
        add('R12', 'RED', `${id}: de-vig applied to a board whose raw sum is ${rawSum.toFixed(4)} (outside [${T.SUM_LO}, ${T.SUM_HI}])`, { id });
      }
    }
  }
  if (info.R9.size) add('R9', 'INFO', `browse: ${infoLegs.R9} fabricated-0.5 leg(s) on ${info.R9.size} stored record(s) (recomputed on serve)`);
  if (info.R10.size) add('R10', 'INFO', `browse: ${infoLegs.R10} witness-less midpoint leg(s) on ${info.R10.size} stored record(s) (recomputed on serve)`);

  // ================= series (watched, cron rows only) =================
  const val = (h) => num(h.probability ?? h.dominant_prob ?? h.implied_median);
  for (const id of watched) {
    if (isResolved(id)) continue;
    const rows = cronOf(id);
    // R14 — implausible jump
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i];
      if (slotMs(b) < windowStart) continue;
      if ((slotMs(b) - slotMs(a)) / H > T.JUMP_GAP_H) continue;
      if (a.dominant_outcome && b.dominant_outcome && a.dominant_outcome !== b.dominant_outcome) continue;
      const va = num(a.probability ?? a.dominant_prob), vb = num(b.probability ?? b.dominant_prob);
      if (!finite(va) || !finite(vb)) continue;
      const dv = Math.abs(vb - va);
      if (dv > T.JUMP_MAX) {
        add('R14', 'AMBER', `${id}: moved ${va} → ${vb} (|Δ| ${dv.toFixed(3)}) between ${slotKey(a.snapshot_date, a.snapshot_hour)} and ${slotKey(b.snapshot_date, b.snapshot_hour)}`,
          { id, slot: slotKey(b.snapshot_date, b.snapshot_hour) });
      }
    }
    // R15 — frozen feed (trailing identical run)
    if (latestBy[id]?.lifecycle_state === 'OPEN' && rows.length) {
      const last = val(rows.at(-1));
      let run = 0;
      for (let i = rows.length - 1; i >= 0 && last !== null && val(rows[i]) === last; i--) run++;
      if (run > T.FROZEN_SLOTS) add('R15', 'AMBER', `${id}: value ${last} unchanged for the last ${run} cron slots`, { id });
    }
  }

  return F;
}
