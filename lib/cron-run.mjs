// lib/cron-run.mjs — the ONE wrapper every cron route runs its work through (lease + heartbeat; migration 0026).
//
// withCronJob(job, ttlS, fn, opts):
//   1. takes the lease (opts.leaseKey ?? job) for ttlS seconds. Held by another run → 200 {status:'skipped_locked'}
//      and NOTHING is written (no heartbeat, no work).
//   2. heartbeat start: last_start = now, last_status = 'running' (last_ok untouched).
//   3. runs fn() → { status, body, summary?, background? }. A throw becomes 500 {error:'internal', ref}.
//   4. heartbeat end: last_status ok (< 400) / aborted (503) / error (anything else), summary = compact run summary
//      + rss (process.memoryUsage().rss) + ms; last_ok = now only on ok.
//   5. releases the lease in `finally`.
//   `background` (with opts.schedule, e.g. next/server after()): the response is returned at once, and the lease
//   stays held until the background work ends; steps 4 and 5 run after it.
//
// Deploy-order safety: if 0026 is not applied (lease RPC / heartbeat table missing), the run still happens, with
// no lease and no heartbeat, and every such run logs loudly. Any OTHER lease error aborts the run (503
// lease_unavailable): running unlocked on an unknown failure could duplicate writes (D20 fail loud).
//
// Pure of framework imports: returns { status, body }; the route wraps it in a Response.

import { randomUUID } from 'node:crypto';
import { internalErrorBody } from './safe-error.mjs';
import { CRON_STORE } from './cron-store.mjs';

/**
 * Lease TTL per job, seconds. Each is ≥ the route's maxDuration (so a live run never loses its lease) and frees a
 * hard-killed run's lease soon after Vercel kills it:
 *   scan 90 (maxDuration 60, every minute) · universe 1200 (300, every 15 min) · score 300 (60, hourly) ·
 *   calibration-refresh 360 (300, daily) · snapshot 360 (60, twice daily) ·
 *   backfill 360 (maxDuration 300 + 60 s margin; leased PER MARKET, key `backfill:<id>`, so different markets
 *   backfill in parallel and only a second rebuild of the same market is skipped).
 */
export const CRON_LEASE_TTL_S = Object.freeze({
  scan: 90,
  universe: 1200,
  score: 300,
  'calibration-refresh': 360,
  snapshot: 360,
  backfill: 360,
});

export const MISSING_SCHEMA_LOG = '[cron-run] LEASE/HEARTBEAT TABLES MISSING (migration 0026 not applied): running WITHOUT a lease or heartbeat';

const MAX_SUMMARY_KEYS = 40;
const MAX_SUMMARY_STRING = 200;

/** Top-level scalar fields of a run summary (numbers, booleans, null, short strings), ≤ 40 keys. Pure. */
export function compactSummary(summary) {
  const out = {};
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return out;
  for (const [k, v] of Object.entries(summary)) {
    if (Object.keys(out).length >= MAX_SUMMARY_KEYS) break;
    const ok =
      v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= MAX_SUMMARY_STRING);
    if (ok) out[k] = v;
  }
  return out;
}

/** Heartbeat status for an HTTP status: < 400 ok, 503 aborted, anything else error. Pure. */
export function outcomeForStatus(status) {
  if (Number.isInteger(status) && status < 400) return 'ok';
  if (status === 503) return 'aborted';
  return 'error';
}

/**
 * @param {string} job  heartbeat key (scan | universe | score | calibration-refresh | snapshot | backfill)
 * @param {number} ttlS lease TTL in seconds
 * @param {() => Promise<{status:number, body:object, summary?:object, background?: () => Promise<{status?:number, summary?:object}>}>} fn
 * @param {object} [opts] { leaseKey, store, log, now, holder, rss, schedule }
 * @returns {Promise<{status:number, body:object}>}
 */
export async function withCronJob(job, ttlS, fn, opts = {}) {
  const {
    leaseKey = job,
    store = CRON_STORE,
    log = console,
    now = Date.now,
    holder = randomUUID(),
    rss = () => process.memoryUsage().rss,
    schedule = null,
  } = opts;
  const t0 = now();
  let degraded = false; // 0026 missing: no lease, no heartbeat

  // 1. lease
  try {
    const got = await store.acquireLease(leaseKey, holder, ttlS);
    if (got !== true) return { status: 200, body: { status: 'skipped_locked', job } };
  } catch (e) {
    if (!e?.missing) {
      const body = { status: 'aborted', reason: 'lease_unavailable', ...internalErrorBody(e, `${job} lease`, log.error) };
      delete body.error;
      return { status: 503, body };
    }
    degraded = true;
    log.error(MISSING_SCHEMA_LOG, JSON.stringify({ job, leaseKey }));
  }

  const beat = async (row) => {
    if (degraded) return;
    try {
      await store.writeHeartbeat(row);
    } catch (e) {
      if (e?.missing) {
        degraded = true;
        log.error(MISSING_SCHEMA_LOG, JSON.stringify({ job, leaseKey }));
        return;
      }
      log.error(`[cron-run] heartbeat write failed for ${job}:`, e?.message ?? String(e));
    }
  };
  const release = async () => {
    if (degraded) return;
    try {
      await store.releaseLease(leaseKey, holder);
    } catch (e) {
      log.error(`[cron-run] lease release failed for ${leaseKey} (it expires in ≤ ${ttlS}s):`, e?.message ?? String(e));
    }
  };
  const end = async (status, summary) => {
    const outcome = outcomeForStatus(status);
    const t1 = now();
    const row = {
      job,
      last_status: outcome,
      summary: { ...compactSummary(summary), httpStatus: status, rss: rss(), ms: t1 - t0 },
    };
    if (outcome === 'ok') row.last_ok = new Date(t1).toISOString();
    await beat(row);
  };

  let handedOff = false;
  try {
    // 2. heartbeat start
    await beat({ job, last_start: new Date(t0).toISOString(), last_status: 'running' });
    // 3. the work
    let result;
    try {
      result = await fn();
    } catch (e) {
      result = { status: 500, body: internalErrorBody(e, job, log.error) };
    }
    if (typeof result?.background === 'function') {
      const background = result.background;
      if (!schedule) throw new Error(`withCronJob(${job}): fn returned background work but no opts.schedule was given`);
      handedOff = true;
      schedule(async () => {
        let status = 500;
        let summary;
        try {
          const out = (await background()) ?? {};
          status = out.status ?? 200;
          summary = out.summary;
        } catch (e) {
          internalErrorBody(e, `${job} background`, log.error);
        } finally {
          try {
            await end(status, summary);
          } finally {
            await release();
          }
        }
      });
      return { status: result.status, body: result.body };
    }
    // 4. heartbeat end
    await end(result.status, result.summary ?? result.body);
    return { status: result.status, body: result.body };
  } finally {
    // 5. release (unless the background work owns the lease now)
    if (!handedOff) await release();
  }
}
