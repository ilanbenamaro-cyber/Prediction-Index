// lib/health.mjs — the pure half of GET /api/health: heartbeat rows + now → { status, body }.
//
// Public endpoint (ruling R5): ages only. No run summaries, no error text, no secrets. A job is ok when its last
// ok run is at most limitSec old. HTTP 200 only when every watched job is ok; 503 otherwise. backfill is
// on-demand, so it is not watched. universeAgeSec (scan_universe.refreshed_at) is informational: the scan already
// refuses a universe older than 45 min, which turns the scan red.
import { HOSTED_VERCEL } from './freshness-schedule.mjs';

const MIN = 60;
const HOUR = 3600;

/** Max age of the last ok run, seconds. snapshot is derived from the vercel.json snapshot crons (17 h today). */
export const HEALTH_LIMITS_SEC = Object.freeze({
  scan: 5 * MIN,
  universe: 45 * MIN,
  score: 2 * HOUR,
  'calibration-refresh': 26 * HOUR,
  snapshot: HOSTED_VERCEL.threshold_hours * HOUR,
});

export const HEALTH_JOBS = Object.freeze(Object.keys(HEALTH_LIMITS_SEC));

const ageSec = (iso, nowMs) => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((nowMs - t) / 1000)) : null;
};

/**
 * @param {{kind:'ok', rows:Array<{job:string,last_ok:string|null}>, universeRefreshedAt:string|null}
 *        | {kind:'missing'} | {kind:'error'}} input
 * @param {number} nowMs
 * @returns {{ status: 200 | 503, body: object }}
 */
export function healthReport(input, nowMs) {
  if (input?.kind === 'missing') return { status: 503, body: { ok: false, reason: 'not_configured' } };
  if (input?.kind !== 'ok' || !Array.isArray(input.rows)) return { status: 503, body: { ok: false, reason: 'unavailable' } };
  const lastOk = new Map(input.rows.filter((r) => r && typeof r.job === 'string').map((r) => [r.job, r.last_ok]));
  const jobs = {};
  for (const job of HEALTH_JOBS) {
    const limitSec = HEALTH_LIMITS_SEC[job];
    const age = ageSec(lastOk.get(job), nowMs);
    jobs[job] = { ok: age !== null && age <= limitSec, ageSec: age, limitSec };
  }
  const ok = HEALTH_JOBS.every((j) => jobs[j].ok);
  return { status: ok ? 200 : 503, body: { ok, jobs, universeAgeSec: ageSec(input.universeRefreshedAt, nowMs) } };
}
