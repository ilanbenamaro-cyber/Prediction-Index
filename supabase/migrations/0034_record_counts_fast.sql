-- 0034_record_counts_fast.sql — record_counts() without detoasting the event payloads (release check 2026-12-20).
--
-- On prod, record_counts() (0024) took ≈ 25 s: it unpacked every opened/resized event's jsonb payload (≈ 26k edge +
-- 34k calibration rows, books included) to decide "counted", far over the API's 8 s statement timeout, so
-- /track-record and verify-scores failed with 57014. The counted rule is unchanged (core/record/value.js isCounted:
-- tradable === true and value >= $1; edge value = net, calibration value = evPerShare * shares in float8, as JS).
--
-- 1. Four partial indexes. *_signal_ids_idx: one entry per opened/resized event (the id only). *_counted_idx: one entry
--    per COUNTED opened/resized event; the counted test is the index predicate, evaluated once per row at insert time.
--    Every cast sits inside CASE after a jsonb_typeof guard (PostgreSQL does not order AND operands), and the float8
--    casts are bounded (|v| < 1e300; < 1e150 for the two factors of a product), so no payload shape can make an
--    insert into the append-only logs fail.
--    Plain CREATE INDEX (the SQL editor runs in a transaction): a brief write lock while each index builds.
-- 2. record_counts(): same signature, same rows. The id lists come from the signal_ids indexes and "counted" is an
--    EXISTS on the counted indexes; each predicate is written exactly as its index's predicate so the planner can
--    prove the match. The rest of the body is 0024's. Twin: lib/record-display.mjs recordCounts (verify-scores).
--
-- Indexes do not touch the append-only REVOKEs of 0019/0020. Function: security invoker, empty search_path,
-- execute for service_role only (gotchas 1 and 2). Apply AFTER 0033 as ONE unit in the SQL editor to DEV, then PROD.
-- Reversible via 0034_record_counts_fast_down.sql. Verify block at the bottom.

create index if not exists edge_events_signal_ids_idx on public.edge_events (edge_id)
  where kind in ('opened', 'resized');
create index if not exists edge_events_counted_idx on public.edge_events (edge_id)
  where kind in ('opened', 'resized')
    and (edge -> 'tradable') = 'true'::jsonb
    and case when jsonb_typeof(edge -> 'net') = 'number' and abs((edge -> 'net')::numeric) < 1e300
             then (edge -> 'net')::float8 >= 1 else false end;
create index if not exists calibration_events_signal_ids_idx on public.calibration_events (signal_id)
  where kind in ('opened', 'resized');
create index if not exists calibration_events_counted_idx on public.calibration_events (signal_id)
  where kind in ('opened', 'resized')
    and (signal -> 'tradable') = 'true'::jsonb
    and (signal -> 'kind') = '"calibration"'::jsonb
    and case when jsonb_typeof(signal -> 'evPerShare') = 'number' and jsonb_typeof(signal -> 'shares') = 'number'
                  and abs((signal -> 'evPerShare')::numeric) < 1e150 and abs((signal -> 'shares')::numeric) < 1e150
             then (signal -> 'evPerShare')::float8 * (signal -> 'shares')::float8 >= 1 else false end;

create or replace function public.record_counts()
returns table (edge_open bigint, calibration_open bigint, not_counted_logged bigint, missing_display bigint,
               counted_anchor_keys text[])
language sql stable security invoker set search_path = ''
as $$
  with sig as (
    select 'edge'::text as kind, a.edge_id as signal_id,
           exists (select 1 from public.edge_events c
                    where c.edge_id = a.edge_id
                      and c.kind in ('opened', 'resized')
                      and (c.edge -> 'tradable') = 'true'::jsonb
                      and case when jsonb_typeof(c.edge -> 'net') = 'number' and abs((c.edge -> 'net')::numeric) < 1e300
                               then (c.edge -> 'net')::float8 >= 1 else false end) as counted
      from (select distinct e.edge_id from public.edge_events e where e.kind in ('opened', 'resized')) a
    union all
    select 'calibration'::text, a.signal_id,
           exists (select 1 from public.calibration_events c
                    where c.signal_id = a.signal_id
                      and c.kind in ('opened', 'resized')
                      and (c.signal -> 'tradable') = 'true'::jsonb
                      and (c.signal -> 'kind') = '"calibration"'::jsonb
                      and case when jsonb_typeof(c.signal -> 'evPerShare') = 'number' and jsonb_typeof(c.signal -> 'shares') = 'number'
                                    and abs((c.signal -> 'evPerShare')::numeric) < 1e150 and abs((c.signal -> 'shares')::numeric) < 1e150
                               then (c.signal -> 'evPerShare')::float8 * (c.signal -> 'shares')::float8 >= 1 else false end)
      from (select distinct e.signal_id from public.calibration_events e where e.kind in ('opened', 'resized')) a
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

insert into public.schema_migrations (version, name, checksum) values ('0034', '0034_record_counts_fast', '6e410a0ce5fcc8025c47d402c83cae4059df059d2ae0959dcb83d973bcadc5b5') on conflict (version) do nothing;

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- VERIFY (paste after applying; every statement is read-only)
--
-- -- a) the four indexes exist (expect 4 rows)
-- select indexname from pg_indexes where schemaname = 'public' and indexname in ('edge_events_signal_ids_idx',
--   'edge_events_counted_idx', 'calibration_events_signal_ids_idx', 'calibration_events_counted_idx');
-- -- b) the plan reads the indexes, not the payloads (expect Index Only Scan / Index Scan on *_signal_ids_idx and
-- --    *_counted_idx; no Seq Scan on edge_events or calibration_events), and runs well under 8 s
-- explain analyze select * from public.record_counts();
-- -- c) grants unchanged (expect t, f, f)
-- select has_function_privilege('service_role', 'public.record_counts()', 'execute') as sr,
--        has_function_privilege('anon', 'public.record_counts()', 'execute') as anon,
--        has_function_privilege('authenticated', 'public.record_counts()', 'execute') as authd;
-- Parity with the JS reference (and with 0024's body): node scripts/gates/verify-scores.mjs [--prod] (read-only).
