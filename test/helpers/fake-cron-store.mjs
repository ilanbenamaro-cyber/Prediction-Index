// test/helpers/fake-cron-store.mjs — in-memory twin of migration 0026 (cron_lease + acquire/release_lease,
// cron_heartbeat upsert that only changes the columns it is given). `clock()` is the database's now() in ms.

export function makeFakeCronStore({ clock = () => Date.now(), missing = false } = {}) {
  const leases = new Map(); // job -> { holder, expiresAt }
  const heartbeats = new Map(); // job -> row
  const writes = []; // every heartbeat upsert, in order
  const calls = [];
  const missingErr = (what) => Object.assign(new Error(`cron-store ${what}: not found`), { code: 'PGRST202', missing: true });

  return {
    leases,
    heartbeats,
    writes,
    calls,
    /** insert … on conflict (job) do update … where cron_lease.expires_at < now() returning */
    async acquireLease(job, holder, ttlS) {
      calls.push(['acquire', job, holder, ttlS]);
      if (missing) throw missingErr('acquire_lease');
      if (!job || !holder || !Number.isInteger(ttlS) || ttlS < 1 || ttlS > 3600) {
        throw Object.assign(new Error('acquire_lease: invalid arguments'), { code: '22023' });
      }
      const now = clock();
      const cur = leases.get(job);
      if (cur && !(cur.expiresAt < now)) return false;
      leases.set(job, { holder, expiresAt: now + ttlS * 1000 });
      return true;
    },
    /** delete … where job = p_job and holder = p_holder */
    async releaseLease(job, holder) {
      calls.push(['release', job, holder]);
      if (missing) throw missingErr('release_lease');
      const cur = leases.get(job);
      if (!cur || cur.holder !== holder) return false;
      leases.delete(job);
      return true;
    },
    async writeHeartbeat(row) {
      calls.push(['heartbeat', row.job, row.last_status]);
      if (missing) throw Object.assign(new Error('cron_heartbeat: not found'), { code: 'PGRST205', missing: true });
      writes.push(structuredClone(row));
      heartbeats.set(row.job, { ...(heartbeats.get(row.job) ?? {}), ...structuredClone(row) });
    },
  };
}
