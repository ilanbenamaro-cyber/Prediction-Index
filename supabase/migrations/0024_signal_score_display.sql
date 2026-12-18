-- 0024_signal_score_display.sql — the /track-record read model (ruling R10): one insert-once display row per score.
--
-- 1. signal_score_display: the subset of a score's counted event payload the page prints (labels, links, bins, the
--    books hash) plus what the page derives from the score's legs (resolution time, the calibration leg's side/won),
--    built by lib/record-display.mjs buildDisplay. Written by /api/score right after each new score row, and back-filled
--    there (up to 300 older scores per run). The page reads signal_scores (light columns) + this table only, never the
--    event logs. signal_scores is not altered. Insert-once: update/delete/truncate revoked from every API role
--    (the 0019 pattern); deny-all RLS (enabled, no policies; service_role bypasses RLS, so the grants are the gate).
--    The primary key is a foreign key, so there is no sequence to grant.
-- 2. record_counts(): the counts the page cannot take from score rows, in one round trip (twin of the JS reference
--    lib/record-display.mjs recordCounts, cross-checked by scripts/gates/verify-scores.mjs):
--      edge_open / calibration_open  signals with a counted opened/resized event and no qualified score row
--      not_counted_logged            signals with opened/resized events, none counted
--      missing_display               score rows without a display row (back-fill progress; 0 when done)
--      counted_anchor_keys           'kind|signal_id' of counted signals that also have an anchor-basis row
--    counted = core/record/value.js isCounted: tradable === true and value >= $1 (edge: net; calibration:
--    kind 'calibration' and evPerShare * shares, in float8 like JS). Each payload is detoasted once (jsonb_to_record).
--
-- Explicit grants per gotchas 1 and 2. Apply by hand to DEV, then PROD (after 0021). Reversible via
-- 0024_signal_score_display_down.sql. Verify block at the bottom.

-- 1. display table (insert-once)
create table public.signal_score_display (
  score_id bigint primary key references public.signal_scores (id),
  display  jsonb not null,
  built_at timestamptz not null default now()
);

alter table public.signal_score_display enable row level security;

revoke all on public.signal_score_display from public, anon, authenticated;
revoke update, delete, truncate on public.signal_score_display from public, anon, authenticated, service_role;
grant select, insert on public.signal_score_display to service_role;

-- 2. counts RPC
create or replace function public.record_counts()
returns table (edge_open bigint, calibration_open bigint, not_counted_logged bigint, missing_display bigint,
               counted_anchor_keys text[])
language sql stable security invoker set search_path = ''
as $$
  with sig as (
    select 'edge'::text as kind, e.edge_id as signal_id,
           bool_or(case when x.tradable = 'true'::jsonb and jsonb_typeof(x.net) = 'number'
                        then x.net::float8 >= 1 else false end) as counted
      from public.edge_events e
      left join lateral jsonb_to_record(e.edge) as x(tradable jsonb, net jsonb) on true
     where e.kind in ('opened', 'resized')
     group by e.edge_id
    union all
    select 'calibration'::text, c.signal_id,
           bool_or(case when x.tradable = 'true'::jsonb and x.kind = '"calibration"'::jsonb
                         and jsonb_typeof(x."evPerShare") = 'number' and jsonb_typeof(x.shares) = 'number'
                        then x."evPerShare"::float8 * x.shares::float8 >= 1 else false end)
      from public.calibration_events c
      left join lateral jsonb_to_record(c.signal) as x(tradable jsonb, kind jsonb, "evPerShare" jsonb, shares jsonb) on true
     where c.kind in ('opened', 'resized')
     group by c.signal_id
  ),
  q as (select distinct s.kind, s.signal_id from public.signal_scores s where s.basis = 'qualified'),
  a as (select distinct s.kind, s.signal_id from public.signal_scores s where s.basis = 'anchor')
  select
    (select count(*) from sig where sig.kind = 'edge' and sig.counted
        and not exists (select 1 from q where q.kind = sig.kind and q.signal_id = sig.signal_id))::bigint,
    (select count(*) from sig where sig.kind = 'calibration' and sig.counted
        and not exists (select 1 from q where q.kind = sig.kind and q.signal_id = sig.signal_id))::bigint,
    (select count(*) from sig where not sig.counted)::bigint,
    (select count(*) from public.signal_scores s
      where not exists (select 1 from public.signal_score_display d where d.score_id = s.id))::bigint,
    coalesce((select array_agg(sig.kind || '|' || sig.signal_id order by sig.kind, sig.signal_id)
                from sig join a on a.kind = sig.kind and a.signal_id = sig.signal_id
               where sig.counted), '{}'::text[])
$$;
revoke execute on function public.record_counts() from public, anon, authenticated;
grant execute on function public.record_counts() to service_role;

notify pgrst, 'reload schema';

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- VERIFY (paste after applying; every statement is read-only)
--
-- -- a) table, RLS on, no policies, FK to signal_scores
-- select c.relrowsecurity as rls, (select count(*) from pg_policies p where p.schemaname = 'public'
--          and p.tablename = 'signal_score_display') as policies
--   from pg_class c join pg_namespace n on n.oid = c.relnamespace
--  where n.nspname = 'public' and c.relname = 'signal_score_display';                        -- t, 0
-- select conname, pg_get_constraintdef(oid) from pg_constraint
--  where conrelid = 'public.signal_score_display'::regclass;                                 -- pkey + fkey signal_scores(id)
--
-- -- b) grants: service_role select+insert only; no client role anything (expect t,t,f,f,f / f,f,f,f for anon, authenticated)
-- select r, has_table_privilege(r, 'public.signal_score_display', 'select') as sel,
--        has_table_privilege(r, 'public.signal_score_display', 'insert') as ins,
--        has_table_privilege(r, 'public.signal_score_display', 'update') as upd,
--        has_table_privilege(r, 'public.signal_score_display', 'delete') as del,
--        has_table_privilege(r, 'public.signal_score_display', 'truncate') as trunc
--   from unnest(array['service_role', 'anon', 'authenticated']) r;
-- select has_function_privilege('service_role', 'public.record_counts()', 'execute') as sr,
--        has_function_privilege('anon', 'public.record_counts()', 'execute') as anon,
--        has_function_privilege('authenticated', 'public.record_counts()', 'execute') as authd;  -- t, f, f
--
-- -- c) the RPC runs, and its timing (expect a few hundred ms warm; well under the statement timeout)
-- explain analyze select * from public.record_counts();
-- select * from public.record_counts();   -- missing_display = count(signal_scores) right after apply
-- select count(*) from public.signal_scores;
--
-- -- d) after a few /api/score runs: the back-fill converges (missing_display falls by <= 300 per run to 0)
-- select missing_display from public.record_counts();
-- Parity of every count with the JS reference: node scripts/gates/verify-scores.mjs [--prod] (read-only).
