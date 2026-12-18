// core/freshness.js — Tier-1 data-freshness policy.
//
// Why this exists: a silently stale number is a trust failure for this product. The
// feed must DISCLOSE how old its data is and when to consider it stale, under one
// documented policy that the dashboard, the API, and any downstream consumer apply
// identically. Pure: a function of the snapshot's own as-of timestamp plus one
// documented constant — no external input, so it stays Tier-1 (no assumption).

// A freshness SCHEDULE describes the pipeline that PRODUCED a snapshot. The served
// expected_cadence + policy text are only true for that pipeline, so the schedule is an
// INPUT to buildFreshness (core stays pure and config-driven, D3: it never reads
// vercel.json or a workflow file itself). Two pipelines exist:
//
//   V1_ACTIONS    — the retired v1 GitHub Actions cron that produced the pinned v1 record.
//                   DEFAULT, so the v1/pinned path (and parity Gate 2, which deep-equals
//                   derived.freshness) is byte-identical.
//   HOSTED_VERCEL — the hosted product's Vercel `/api/snapshot` crons. Built by lib/
//                   (lib/freshness-schedule.mjs) from vercel.json via hostedScheduleFromCrons.
//
// Every threshold is DERIVED from schedule facts, never a free-standing literal (audit
// P0-1: the old 50h literal desynced when the cadence changed). test/schedule-coupling
// re-derives both gap profiles from the cron sources and fails loudly on drift.

// V1: the retired `.github/workflows/update.yml` (deleted, CQ P1-7), `0 0,12,14,16,18,20,22 * * *` — every 2h 12:00–22:00
// UTC plus 00:00, daily incl. weekends; the overnight pause (00:00 → 12:00) is the largest
// scheduled gap. Threshold = max gap + one fully-missed run + Actions queue jitter = 17h.
export const V1_ACTIONS = Object.freeze({
  id: 'v1_actions',
  CADENCE_H: 2, // gap between snapshots while active (12:00–22:00 + 00:00 UTC)
  MAX_EXPECTED_GAP_H: 12, // the overnight pause, 00:00 → 12:00 UTC
  JITTER_MARGIN_H: 3, // Actions queue-delay allowance
  threshold_hours: 12 + 2 + 3,
  expected_cadence: 'every 2h, 12:00–00:00 UTC (overnight pause 00:00–12:00 UTC), incl. weekends',
  policy: (t) => `Considered stale ${t}h after as_of (= max scheduled gap 12h overnight pause + 2h one missed run + 3h queue jitter). Live age = now − as_of; stale = now > stale_after.`,
});

/** Back-compat alias: the v1 schedule facts (tests). */
export const SCHEDULE = V1_ACTIONS;

/** Jitter allowance on a Vercel cron firing (Vercel runs crons within the scheduled minute-hour). */
export const VERCEL_JITTER_H = 1;

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Parse daily cron expressions ("M H * * *", literal minute + explicit hour list) into sorted
 * UTC firing times in minutes-of-day. Rejects steps/ranges/non-daily crons LOUDLY: format drift
 * must force a human to re-derive the schedule, not be silently misread.
 */
export function parseDailyCrons(crons) {
  if (!Array.isArray(crons) || crons.length === 0) throw new Error('parseDailyCrons: no crons given');
  const mins = [];
  for (const c of crons) {
    const f = String(c).trim().split(/\s+/);
    if (f.length !== 5) throw new Error(`parseDailyCrons: unexpected field count "${c}"`);
    const [m, h, dom, mon, dow] = f;
    if (dom !== '*' || mon !== '*' || dow !== '*') throw new Error(`parseDailyCrons: not a daily cron "${c}"`);
    if (!/^\d+$/.test(m)) throw new Error(`parseDailyCrons: minute must be a literal "${c}"`);
    if (!/^\d+(,\d+)*$/.test(h)) throw new Error(`parseDailyCrons: hour must be an explicit list "${c}"`);
    for (const hh of h.split(',').map(Number)) mins.push(hh * 60 + Number(m));
  }
  return [...new Set(mins)].sort((a, b) => a - b);
}

/** Max gap (hours) between consecutive daily firings, including the wrap to the next day. */
export function maxGapHours(firingMinutes) {
  if (firingMinutes.length === 1) return 24;
  let max = 0;
  for (let i = 1; i < firingMinutes.length; i++) max = Math.max(max, firingMinutes[i] - firingMinutes[i - 1]);
  max = Math.max(max, 24 * 60 - firingMinutes[firingMinutes.length - 1] + firingMinutes[0]);
  return max / 60;
}

/**
 * The HOSTED schedule from the Vercel `/api/snapshot` cron expressions (pure: the caller passes
 * them in). Threshold = max scheduled gap + Vercel jitter. With 02:00 + 18:00 UTC that is
 * 16h + 1h = 17h: a market refreshed on EITHER cron never reads STALE before the next one runs.
 */
export function hostedScheduleFromCrons(crons) {
  const firings = parseDailyCrons(crons);
  const gap = maxGapHours(firings);
  const times = firings.map((x) => `${pad2(Math.floor(x / 60))}:${pad2(x % 60)}`);
  const list = times.length === 1 ? times[0] : `${times.slice(0, -1).join(', ')} and ${times[times.length - 1]}`;
  return Object.freeze({
    id: 'hosted_vercel',
    FIRINGS_UTC: Object.freeze(times),
    MAX_EXPECTED_GAP_H: gap,
    JITTER_MARGIN_H: VERCEL_JITTER_H,
    threshold_hours: gap + VERCEL_JITTER_H,
    expected_cadence: `daily at ${list} UTC (hosted snapshot cron), incl. weekends; on-demand views also refresh`,
    policy: (t) => `Considered stale ${t}h after as_of (= max scheduled gap ${gap}h between the ${list} UTC snapshot runs + ${VERCEL_JITTER_H}h cron jitter). Live age = now − as_of; stale = now > stale_after.`,
  });
}

// CRITICALLY, the 17h TRUST threshold is DISTINCT from CACHE_TTL_HOURS (15min, the server
// recompute horizon in lib/decide-cache-action.mjs): the rail reads cached stale_after WITHOUT
// recomputing per view, so using the 15-min TTL as stale_after made every rail market flip STALE
// ~15min after a cron/view. compute.mjs therefore passes NO threshold (→ the schedule's own).
// (Two horizons — see gotchas "price-match window ≠ liveness window".)
export const STALENESS_THRESHOLD_HOURS = V1_ACTIONS.threshold_hours;
export const EXPECTED_CADENCE = V1_ACTIONS.expected_cadence;

const MS_PER_HOUR = 3_600_000;

/**
 * Freshness policy for a snapshot taken at `asOfISO`. Returns the as-of anchor, the
 * documented threshold, and an absolute `stale_after` instant (= as_of + threshold)
 * so any consumer judges staleness with a single timestamp comparison and no shared
 * formula to drift. The published record carries POLICY ONLY (no frozen age/flag —
 * age is inherently a read-time quantity; baking it at build time would be a lie
 * that goes wrong the moment the file sits unchanged). `schedule` names the pipeline that
 * produced the snapshot (default V1_ACTIONS; hosted builders pass HOSTED_VERCEL). Pass `nowISO` (the live
 * clock, e.g. from the browser) to additionally evaluate `age_hours` + `stale`.
 * @param {{ threshold_hours: number, expected_cadence: string, policy: (t: number) => string }} [schedule]
 */
export function buildFreshness(asOfISO, nowISO = null, thresholdHours = undefined, lifecycle = null, schedule = V1_ACTIONS) {
  const sched = schedule ?? V1_ACTIONS;
  if (thresholdHours == null) thresholdHours = sched.threshold_hours;
  const asOfMs = Date.parse(asOfISO);
  if (Number.isNaN(asOfMs)) throw new Error(`buildFreshness: invalid as_of "${asOfISO}"`);
  const staleAfterMs = asOfMs + thresholdHours * MS_PER_HOUR;
  const out = {
    as_of: asOfISO,
    staleness_threshold_hours: thresholdHours,
    stale_after: new Date(staleAfterMs).toISOString(),
    expected_cadence: sched.expected_cadence,
    policy: sched.policy(thresholdHours),
  };
  // A non-OPEN market (closed/resolved) is FINAL: it has stopped updating by
  // design, so consumers must NOT flag it stale. Additive — absent for OPEN
  // markets (and when no lifecycle is supplied), so OPEN records are unchanged.
  if (lifecycle && lifecycle.state != null && lifecycle.state !== 'OPEN') {
    out.final = true;
    out.lifecycle_state = lifecycle.state;
  }
  if (nowISO != null) {
    const nowMs = Date.parse(nowISO);
    if (Number.isNaN(nowMs)) throw new Error(`buildFreshness: invalid now "${nowISO}"`);
    out.age_hours = Number(((nowMs - asOfMs) / MS_PER_HOUR).toFixed(2));
    out.stale = nowMs > staleAfterMs;
  }
  return out;
}

/** Human "age" label from hours: "3h ago", "2d 4h ago", "just now". */
export function ageLabel(ageHours) {
  if (ageHours == null || !Number.isFinite(ageHours) || ageHours < 1) return 'just now';
  if (ageHours < 24) return `${Math.floor(ageHours)}h ago`;
  const days = Math.floor(ageHours / 24);
  const h = Math.floor(ageHours % 24);
  return h ? `${days}d ${h}h ago` : `${days}d ago`;
}
