-- 0026_cron_heartbeat_lease.sql — cron heartbeat rows and a single-runner lease for every cron route.
--
-- 1. cron_heartbeat: one row per job (scan, universe, score, calibration-refresh, snapshot, backfill). Each run
--    upserts last_start (status 'running') when it starts and last_status / summary (compact run summary + rss +
--    ms) when it ends; last_ok moves only on an ok run. GET /api/health reads last_ok ages. ≈ 1 KB per job.
-- 2. cron_lease: one row per lease key. A run takes the lease before doing anything and releases it in
--    `finally`; while it is held, an overlapping run answers 200 skipped_locked and writes nothing. A row, not
--    pg_try_advisory_lock: PostgREST pools connections, so a session lock would leak or unlock on the wrong
--    connection. A run that is hard-killed (no finally) frees its lease when expires_at passes.
-- 3. acquire_lease(p_job, p_holder, p_ttl_s): ONE insert … on conflict do update … where the existing lease has
--    expired … returning. True iff this holder now holds the lease. Concurrent callers serialize on the row
--    (unique index / row lock), and the loser re-checks the WHERE against the winner's fresh expires_at → false.
--    release_lease(p_job, p_holder): deletes the row only if p_holder holds it (a non-holder's call is a no-op).
--
-- Both tables: RLS on with no policies, every client privilege revoked, explicit service_role grants (gotchas 1
-- and 2). Functions: security invoker, search_path = '', execute for service_role only.
-- Apply as ONE unit in the SQL editor to DEV, then PROD. Reversible via 0026_cron_heartbeat_lease_down.sql
-- (the tables are inert without the code). Verify block at the bottom.

-- 1. heartbeat
create table if not exists public.cron_heartbeat (
  job         text primary key,
  last_start  timestamptz,
  last_ok     timestamptz,
  last_status text check (last_status in ('running', 'ok', 'aborted', 'error')),
  summary     jsonb
);

-- 2. lease
create table if not exists public.cron_lease (
  job        text primary key,
  holder     uuid not null,
  expires_at timestamptz not null
);

alter table public.cron_heartbeat enable row level security;
alter table public.cron_lease enable row level security;

revoke all on public.cron_heartbeat, public.cron_lease from public, anon, authenticated;
grant select, insert, update, delete on public.cron_heartbeat to service_role;
grant select, insert, update, delete on public.cron_lease to service_role;

-- 3. lease RPCs
create or replace function public.acquire_lease(p_job text, p_holder uuid, p_ttl_s int)
returns boolean
language plpgsql volatile security invoker set search_path = ''
as $$
declare
  got text;
begin
  if p_job is null or p_holder is null or p_ttl_s is null or p_ttl_s < 1 or p_ttl_s > 3600 then
    raise exception 'acquire_lease: invalid arguments' using errcode = '22023';
  end if;
  insert into public.cron_lease (job, holder, expires_at)
  values (p_job, p_holder, now() + make_interval(secs => p_ttl_s))
  on conflict (job) do update
     set holder = excluded.holder, expires_at = excluded.expires_at
   where cron_lease.expires_at < now()
  returning cron_lease.job into got;
  return got is not null;
end;
$$;

create or replace function public.release_lease(p_job text, p_holder uuid)
returns boolean
language sql volatile security invoker set search_path = ''
as $$
  with gone as (
    delete from public.cron_lease where job = p_job and holder = p_holder returning 1
  )
  select exists (select 1 from gone);
$$;

revoke execute on function public.acquire_lease(text, uuid, int) from public, anon, authenticated;
revoke execute on function public.release_lease(text, uuid) from public, anon, authenticated;
grant execute on function public.acquire_lease(text, uuid, int) to service_role;
grant execute on function public.release_lease(text, uuid) to service_role;

notify pgrst, 'reload schema';

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- VERIFY (paste after applying; read-only except d, which runs inside a transaction that is rolled back)
--
-- -- a) tables exist with RLS on and no policies (expect 2 rows, rls = t, policies = 0)
-- select c.relname, c.relrowsecurity as rls,
--        (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
--   from pg_class c join pg_namespace n on n.oid = c.relnamespace
--  where n.nspname = 'public' and c.relname in ('cron_heartbeat', 'cron_lease');
--
-- -- b) table grants: service_role only (expect t, f, f, f for each table and privilege)
-- select o, p, has_table_privilege('service_role', o, p) as sr, has_table_privilege('anon', o, p) as anon,
--        has_table_privilege('authenticated', o, p) as authd, has_table_privilege('public', o, p) as pub
--   from unnest(array['public.cron_heartbeat', 'public.cron_lease']) o
--   cross join unnest(array['select', 'insert', 'update', 'delete']) p;
--
-- -- c) function grants and settings (expect sr = t, anon = f, authd = f, prosecdef = f, proconfig {search_path=""})
-- select f, has_function_privilege('service_role', f, 'execute') as sr,
--        has_function_privilege('anon', f, 'execute') as anon,
--        has_function_privilege('authenticated', f, 'execute') as authd,
--        (select prosecdef from pg_proc where oid = f::regprocedure) as prosecdef,
--        (select proconfig from pg_proc where oid = f::regprocedure) as proconfig
--   from unnest(array['public.acquire_lease(text,uuid,integer)', 'public.release_lease(text,uuid)']) f;
--
-- -- d) lease semantics (writes, then rolls back; expect t, f, f, t, t)
-- begin;
-- select public.acquire_lease('__verify__', '00000000-0000-0000-0000-000000000001', 60) as first_holder;   -- t
-- select public.acquire_lease('__verify__', '00000000-0000-0000-0000-000000000002', 60) as second_holder;  -- f
-- select public.release_lease('__verify__', '00000000-0000-0000-0000-000000000002') as non_holder_release; -- f
-- select public.release_lease('__verify__', '00000000-0000-0000-0000-000000000001') as holder_release;     -- t
-- select public.acquire_lease('__verify__', '00000000-0000-0000-0000-000000000002', 60) as after_release;  -- t
-- rollback;
--
-- -- e) after the first cron runs: one row per job, last_status ok, summary has rss and ms
-- select job, last_start, last_ok, last_status, summary->'rss' as rss, summary->'ms' as ms
--   from public.cron_heartbeat order by job;
-- select * from public.cron_lease;   -- usually empty (leases are released in finally)
