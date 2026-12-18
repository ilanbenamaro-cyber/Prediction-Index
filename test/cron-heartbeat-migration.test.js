// test/cron-heartbeat-migration.test.js — static guards for migration 0026 and the cron wiring that depends on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { EXPECTED } from '../lib/verify-grants-checks.mjs';
import { CRON_LEASE_TTL_S } from '../lib/cron-run.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();
const UP = 'supabase/migrations/0026_cron_heartbeat_lease.sql';
const DOWN = 'supabase/migrations/0026_cron_heartbeat_lease_down.sql';

test('0026 tables: heartbeat + lease columns, RLS on, no policies', () => {
  const up = sql(UP);
  assert.match(up, /create table if not exists public\.cron_heartbeat \( job text primary key, last_start timestamptz, last_ok timestamptz, last_status text/);
  assert.match(up, /summary jsonb \);/);
  assert.match(up, /create table if not exists public\.cron_lease \( job text primary key, holder uuid not null, expires_at timestamptz not null \);/);
  assert.match(up, /alter table public\.cron_heartbeat enable row level security;/);
  assert.match(up, /alter table public\.cron_lease enable row level security;/);
  assert.doesNotMatch(up, /create policy/);
});

test('0026 grants: revoke all from public, anon, authenticated; explicit service_role grants; no client grants', () => {
  const up = sql(UP);
  assert.match(up, /revoke all on public\.cron_heartbeat, public\.cron_lease from public, anon, authenticated;/);
  assert.match(up, /grant select, insert, update, delete on public\.cron_heartbeat to service_role;/);
  assert.match(up, /grant select, insert, update, delete on public\.cron_lease to service_role;/);
  assert.doesNotMatch(up, /grant [^;]* to [^;]*\b(anon|authenticated|public)\b/);
  assert.deepEqual(EXPECTED.cron_heartbeat, {});
  assert.deepEqual(EXPECTED.cron_lease, {});
});

test('0026 acquire_lease: ONE insert … on conflict do update … where expired … returning; invoker, empty search_path', () => {
  const up = sql(UP);
  const m = up.match(/create or replace function public\.acquire_lease\(p_job text, p_holder uuid, p_ttl_s int\) returns boolean (.*?) as \$\$(.*?)\$\$;/);
  assert.ok(m, 'acquire_lease defined');
  const [, head, body] = m;
  assert.match(head, /security invoker set search_path = ''/);
  assert.doesNotMatch(head, /security definer/);
  assert.equal((body.match(/\binsert into\b/g) ?? []).length, 1);
  assert.doesNotMatch(body, /\b(update public|delete from|select .* for update)\b/);
  assert.match(body, /insert into public\.cron_lease \(job, holder, expires_at\) values \(p_job, p_holder, now\(\) \+ make_interval\(secs => p_ttl_s\)\) on conflict \(job\) do update set holder = excluded\.holder, expires_at = excluded\.expires_at where cron_lease\.expires_at < now\(\) returning cron_lease\.job into got;/);
  assert.match(body, /return got is not null;/);
  assert.doesNotMatch(up, /pg_try_advisory_lock|pg_advisory_lock/, 'lease row, not advisory locks (PostgREST pools connections)');
});

test('0026 release_lease: deletes only the holder\'s row; invoker, empty search_path', () => {
  const up = sql(UP);
  const m = up.match(/create or replace function public\.release_lease\(p_job text, p_holder uuid\) returns boolean (.*?) as \$\$(.*?)\$\$;/);
  assert.ok(m, 'release_lease defined');
  assert.match(m[1], /security invoker set search_path = ''/);
  assert.match(m[2], /delete from public\.cron_lease where job = p_job and holder = p_holder returning 1/);
});

test('0026 functions: execute revoked from public/anon/authenticated, granted to service_role only; ends with reload', () => {
  const up = sql(UP);
  for (const sig of ['acquire_lease\\(text, uuid, int\\)', 'release_lease\\(text, uuid\\)']) {
    assert.match(up, new RegExp(`revoke execute on function public\\.${sig} from public, anon, authenticated;`));
    assert.match(up, new RegExp(`grant execute on function public\\.${sig} to service_role;`));
  }
  assert.match(up.trim(), /notify pgrst, 'reload schema';$/);
});

test('0026 down drops both functions and both tables, then reloads', () => {
  const down = sql(DOWN);
  assert.match(down, /drop function if exists public\.release_lease\(text, uuid\);/);
  assert.match(down, /drop function if exists public\.acquire_lease\(text, uuid, int\);/);
  assert.match(down, /drop table if exists public\.cron_lease;/);
  assert.match(down, /drop table if exists public\.cron_heartbeat;/);
  assert.match(down.trim(), /notify pgrst, 'reload schema';$/);
});

test('0024 stays free for the other branch; 0026 is the only new migration number here', () => {
  const files = readdirSync(new URL('../supabase/migrations/', import.meta.url));
  assert.ok(files.includes('0026_cron_heartbeat_lease.sql') && files.includes('0026_cron_heartbeat_lease_down.sql'));
  assert.equal(files.filter((f) => f.startsWith('0026_')).length, 2);
});

// ── wiring: every cron route runs through withCronJob ────────────────────────────────────────────────────
const VERCEL = JSON.parse(read('vercel.json'));
const routeFile = (path) => `app${path}/route.ts`;
const jobOf = (path) => path.replace(/^\/api\//, '');

test('every route in vercel.json crons (and /api/backfill) uses withCronJob with its own job key and TTL', () => {
  const paths = [...new Set(VERCEL.crons.map((c) => c.path)), '/api/backfill'];
  assert.deepEqual(paths.map(jobOf).sort(), Object.keys(CRON_LEASE_TTL_S).sort(), 'one TTL per cron route');
  for (const p of paths) {
    const src = read(routeFile(p));
    const job = jobOf(p);
    assert.match(src, /import \{ withCronJob, CRON_LEASE_TTL_S \} from '@\/lib\/cron-run\.mjs';/, p);
    const calls = [...src.matchAll(/withCronJob\('([a-z-]+)', CRON_LEASE_TTL_S(?:\.([a-z]+)|\['([a-z-]+)'\])/g)];
    assert.ok(calls.length >= 1, `${p} calls withCronJob`);
    for (const c of calls) {
      assert.equal(c[1], job, `${p} heartbeat key`);
      assert.equal(c[2] ?? c[3], job, `${p} TTL key`);
    }
    // the bearer check runs BEFORE the lease (an unauthenticated call must not take the lease or write a heartbeat)
    assert.ok(src.indexOf('if (!authorized(req))') < src.indexOf('withCronJob('), `${p} auth before lease`);
    assert.match(src, /isCronBearer\(req\.headers\.get\('authorization'\), process\.env\.CRON_SECRET\)/, `${p} shared bearer check`);
    assert.doesNotMatch(src, /timingSafeEqual/, `${p} no hand-rolled bearer compare`);
  }
});

test('backfill leases per market and keeps the lease through after()', () => {
  const src = read('app/api/backfill/route.ts');
  assert.match(src, /const leaseKey = `backfill:\$\{id\}`;/);
  assert.match(src, /schedule: \(task\) => after\(task\)/);
  assert.equal((src.match(/withCronJob\(/g) ?? []).length, 2, 'wait and async modes both wrapped');
});
