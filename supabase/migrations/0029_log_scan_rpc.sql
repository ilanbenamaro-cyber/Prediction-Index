-- 0029_log_scan_rpc.sql — one-transaction scan writer (plan PR 2.2; audit BE P1-8).
--
-- public.log_scan(p_kind, p_next, p_diff) does the scan's four writes in ONE transaction (a PostgREST rpc call is one
-- transaction): 1. events (opened, resized, closed — in that order), 2. anchors insert-once, 3. current upsert,
-- 4. absent marks (close grace, 0028), 5. delete closed. Any error raises and nothing is written, so a crash can no
-- longer leave the event log ahead of the current table (which made the next scan re-emit events).
--   p_kind  'edge' | 'calibration'
--   p_next  [{ "id": text, "payload": jsonb }]  the full new current set (payload = the scan's edge / signal)
--   p_diff  { "at": timestamptz, "opened": [id], "resized": [id], "closed": [{ "id": id, "reason"?: text }],
--             "absent": [{ "id": id, "n": int }], "returned": [id] }
--   returns { events, anchors, upserted, absent, deleted } (row counts)
-- Server-side (no longer read by the scan): a closed event's payload and books are the row's logged state; a carried
-- id keeps its logged baseline (only payload, updated_at, absent_scans, gaps change); opened / resized ids get
-- logged = payload; gaps + 1 for `returned`; first_seen_at is set on insert only. An anchor is the id's EARLIEST
-- opened event (covers orphans), inserted only when the id has none, and re-checked (raise if it points elsewhere).
-- JS twins: lib/signal-log-store.mjs buildLogScanArgs (payload) and the JS writer (flags.scanRpc off); the fake
-- PostgREST mirror test/helpers/fake-log-scan.mjs; equivalence test/log-scan-rpc.test.js.
--
-- Privileges: SECURITY INVOKER with an empty search_path, EXECUTE for service_role only. As service_role the function
-- holds exactly the table rights the JS writer had: INSERT/SELECT on the append-only logs and anchors (0019 / 0020
-- revoke UPDATE, DELETE, TRUNCATE there, and nothing here updates or deletes them) and SELECT/INSERT/UPDATE/DELETE on
-- the two current tables. No new relation: lib/verify-grants-checks.mjs is unchanged.
-- Needs 0028 (absent_scans, gaps). Apply by hand to DEV, then PROD (after 0028). Reversible via 0029_log_scan_rpc_down.sql.
-- Verify block at the bottom.

create or replace function public.log_scan(p_kind text, p_next jsonb, p_diff jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_at        timestamptz;
  v_opened    text[];
  v_resized   text[];
  v_relog     text[];
  v_returned  text[];
  v_closed    text[];
  v_need      text[];
  v_bad       text;
  v_expected  int;
  v_events    int := 0;
  v_anchors   int := 0;
  v_upserted  int := 0;
  v_absent    int := 0;
  v_deleted   int := 0;
begin
  if p_kind is null or p_kind not in ('edge', 'calibration') then
    raise exception 'log_scan: unknown kind %', p_kind using errcode = '22023';
  end if;
  if jsonb_typeof(p_next) is distinct from 'array' or jsonb_typeof(p_diff) is distinct from 'object' then
    raise exception 'log_scan: p_next must be an array and p_diff an object' using errcode = '22023';
  end if;
  v_at := (p_diff ->> 'at')::timestamptz;
  if v_at is null then
    raise exception 'log_scan: p_diff.at is required' using errcode = '22023';
  end if;

  select coalesce(array_agg(x), '{}') into v_opened   from jsonb_array_elements_text(coalesce(p_diff -> 'opened', '[]'::jsonb)) as t(x);
  select coalesce(array_agg(x), '{}') into v_resized  from jsonb_array_elements_text(coalesce(p_diff -> 'resized', '[]'::jsonb)) as t(x);
  select coalesce(array_agg(x), '{}') into v_returned from jsonb_array_elements_text(coalesce(p_diff -> 'returned', '[]'::jsonb)) as t(x);
  select coalesce(array_agg(e ->> 'id'), '{}') into v_closed from jsonb_array_elements(coalesce(p_diff -> 'closed', '[]'::jsonb)) as t(e);
  v_relog := v_opened || v_resized;
  v_expected := cardinality(v_opened) + cardinality(v_resized) + cardinality(v_closed);

  -- every opened / resized id must be in p_next
  select r into v_bad from unnest(v_relog) as r
   where not exists (select 1 from jsonb_array_elements(p_next) as n(e) where n.e ->> 'id' = r) limit 1;
  if v_bad is not null then
    raise exception 'log_scan: % id % is not in p_next', p_kind, v_bad using errcode = '22023';
  end if;
  -- never a book-less opened event (a closed event carries the last logged books; checked below)
  select n.e ->> 'id' into v_bad from jsonb_array_elements(p_next) as n(e)
   where n.e ->> 'id' = any(v_opened)
     and not coalesce(case jsonb_typeof(n.e -> 'payload' -> 'booksUsed')
                        when 'array' then jsonb_array_length(n.e -> 'payload' -> 'booksUsed') > 0
                        when 'object' then n.e -> 'payload' -> 'booksUsed' <> '{}'::jsonb
                        else false end, false)
   limit 1;
  if v_bad is not null then
    raise exception 'log_scan: opened event for % has no books', v_bad using errcode = '22023';
  end if;

  if p_kind = 'edge' then
    -- closed ids must still be current, with books in their logged state
    select c into v_bad from unnest(v_closed) as c
     where not exists (select 1 from public.edges_current x where x.id = c) limit 1;
    if v_bad is not null then
      raise exception 'log_scan: closed id % left edges_current mid-scan (overlapping scan?)', v_bad using errcode = 'P0002';
    end if;
    select x.id into v_bad from public.edges_current x
     where x.id = any(v_closed)
       and not coalesce(case jsonb_typeof(x.logged_edge -> 'booksUsed')
                          when 'array' then jsonb_array_length(x.logged_edge -> 'booksUsed') > 0
                          when 'object' then x.logged_edge -> 'booksUsed' <> '{}'::jsonb
                          else false end, false)
     limit 1;
    if v_bad is not null then
      raise exception 'log_scan: closed event for % has no books', v_bad using errcode = '22023';
    end if;

    -- 1. events
    insert into public.edge_events (edge_id, kind, at, edge, books, books_sha256)
    select ev.id, ev.kind, v_at, ev.payload, ev.payload -> 'booksUsed', ev.payload ->> 'booksSha256'
      from (
        select 1 as grp, o.ord, o.id, 'opened'::text as kind, n.e -> 'payload' as payload
          from unnest(v_opened) with ordinality as o(id, ord)
          join lateral (select e from jsonb_array_elements(p_next) as j(e) where j.e ->> 'id' = o.id limit 1) n on true
        union all
        select 2, o.ord, o.id, 'resized', n.e -> 'payload'
          from unnest(v_resized) with ordinality as o(id, ord)
          join lateral (select e from jsonb_array_elements(p_next) as j(e) where j.e ->> 'id' = o.id limit 1) n on true
        union all
        select 3, o.ord, o.id, 'closed', x.logged_edge
          from unnest(v_closed) with ordinality as o(id, ord)
          join public.edges_current x on x.id = o.id
      ) ev
     order by ev.grp, ev.ord;
    get diagnostics v_events = row_count;

    -- 2. anchors (insert-once, earliest opened event)
    select coalesce(array_agg(distinct o), '{}') into v_need from unnest(v_opened) as o
     where not exists (select 1 from public.edge_anchors a where a.edge_id = o);
    insert into public.edge_anchors (edge_id, opened_seq, per_share_cost, shares)
    select f.edge_id, f.seq, (f.edge ->> 'perShareCost')::numeric, (f.edge ->> 'shares')::numeric
      from (select distinct on (e.edge_id) e.edge_id, e.seq, e.edge
              from public.edge_events e
             where e.edge_id = any(v_need) and e.kind = 'opened'
             order by e.edge_id, e.seq) f
    on conflict (edge_id) do nothing;
    get diagnostics v_anchors = row_count;
    select o into v_bad from unnest(v_need) as o
     where (select a.opened_seq from public.edge_anchors a where a.edge_id = o)
           is distinct from (select min(e.seq) from public.edge_events e where e.edge_id = o and e.kind = 'opened')
     limit 1;
    if v_bad is not null then
      raise exception 'log_scan: anchor for % is not its first opened event', v_bad using errcode = 'P0001';
    end if;

    -- 3. current upsert
    insert into public.edges_current as c (id, edge, logged_edge, first_seen_at, updated_at, absent_scans, gaps)
    select n.e ->> 'id', n.e -> 'payload', n.e -> 'payload', v_at, v_at, 0, 0
      from jsonb_array_elements(p_next) as n(e)
    on conflict (id) do update set
      edge = excluded.edge,
      logged_edge = case when excluded.id = any(v_relog) then excluded.edge else c.logged_edge end,
      updated_at = excluded.updated_at,
      absent_scans = 0,
      gaps = c.gaps + case when excluded.id = any(v_returned) then 1 else 0 end;
    get diagnostics v_upserted = row_count;

    -- 4. absent marks (close grace)
    update public.edges_current c set absent_scans = (a.e ->> 'n')::int
      from jsonb_array_elements(coalesce(p_diff -> 'absent', '[]'::jsonb)) as a(e)
     where c.id = a.e ->> 'id';
    get diagnostics v_absent = row_count;

    -- 5. delete closed
    delete from public.edges_current c where c.id = any(v_closed);
    get diagnostics v_deleted = row_count;

  else
    select c into v_bad from unnest(v_closed) as c
     where not exists (select 1 from public.calibration_current x where x.id = c) limit 1;
    if v_bad is not null then
      raise exception 'log_scan: closed id % left calibration_current mid-scan (overlapping scan?)', v_bad using errcode = 'P0002';
    end if;
    select x.id into v_bad from public.calibration_current x
     where x.id = any(v_closed)
       and not coalesce(case jsonb_typeof(x.logged_signal -> 'booksUsed')
                          when 'array' then jsonb_array_length(x.logged_signal -> 'booksUsed') > 0
                          when 'object' then x.logged_signal -> 'booksUsed' <> '{}'::jsonb
                          else false end, false)
     limit 1;
    if v_bad is not null then
      raise exception 'log_scan: closed event for % has no books', v_bad using errcode = '22023';
    end if;

    insert into public.calibration_events (signal_id, kind, at, signal, books, books_sha256, reason)
    select ev.id, ev.kind, v_at, ev.payload, ev.payload -> 'booksUsed', ev.payload ->> 'booksSha256', ev.reason
      from (
        select 1 as grp, o.ord, o.id, 'opened'::text as kind, n.e -> 'payload' as payload, null::text as reason
          from unnest(v_opened) with ordinality as o(id, ord)
          join lateral (select e from jsonb_array_elements(p_next) as j(e) where j.e ->> 'id' = o.id limit 1) n on true
        union all
        select 2, o.ord, o.id, 'resized', n.e -> 'payload', null
          from unnest(v_resized) with ordinality as o(id, ord)
          join lateral (select e from jsonb_array_elements(p_next) as j(e) where j.e ->> 'id' = o.id limit 1) n on true
        union all
        select 3, o.ord, o.e ->> 'id', 'closed', x.logged_signal, o.e ->> 'reason'
          from jsonb_array_elements(coalesce(p_diff -> 'closed', '[]'::jsonb)) with ordinality as o(e, ord)
          join public.calibration_current x on x.id = o.e ->> 'id'
      ) ev
     order by ev.grp, ev.ord;
    get diagnostics v_events = row_count;

    select coalesce(array_agg(distinct o), '{}') into v_need from unnest(v_opened) as o
     where not exists (select 1 from public.calibration_anchors a where a.signal_id = o);
    insert into public.calibration_anchors (signal_id, opened_seq, per_share_cost, shares, bins_version)
    select f.signal_id, f.seq, (f.signal ->> 'perShareCost')::numeric, (f.signal ->> 'shares')::numeric, f.signal ->> 'binsVersion'
      from (select distinct on (e.signal_id) e.signal_id, e.seq, e.signal
              from public.calibration_events e
             where e.signal_id = any(v_need) and e.kind = 'opened'
             order by e.signal_id, e.seq) f
    on conflict (signal_id) do nothing;
    get diagnostics v_anchors = row_count;
    select o into v_bad from unnest(v_need) as o
     where (select a.opened_seq from public.calibration_anchors a where a.signal_id = o)
           is distinct from (select min(e.seq) from public.calibration_events e where e.signal_id = o and e.kind = 'opened')
     limit 1;
    if v_bad is not null then
      raise exception 'log_scan: anchor for % is not its first opened event', v_bad using errcode = 'P0001';
    end if;

    insert into public.calibration_current as c (id, signal, logged_signal, first_seen_at, updated_at, absent_scans, gaps)
    select n.e ->> 'id', n.e -> 'payload', n.e -> 'payload', v_at, v_at, 0, 0
      from jsonb_array_elements(p_next) as n(e)
    on conflict (id) do update set
      signal = excluded.signal,
      logged_signal = case when excluded.id = any(v_relog) then excluded.signal else c.logged_signal end,
      updated_at = excluded.updated_at,
      absent_scans = 0,
      gaps = c.gaps + case when excluded.id = any(v_returned) then 1 else 0 end;
    get diagnostics v_upserted = row_count;

    update public.calibration_current c set absent_scans = (a.e ->> 'n')::int
      from jsonb_array_elements(coalesce(p_diff -> 'absent', '[]'::jsonb)) as a(e)
     where c.id = a.e ->> 'id';
    get diagnostics v_absent = row_count;

    delete from public.calibration_current c where c.id = any(v_closed);
    get diagnostics v_deleted = row_count;
  end if;

  if v_events <> v_expected then
    raise exception 'log_scan: % events written, % expected', v_events, v_expected using errcode = 'P0001';
  end if;
  return jsonb_build_object('events', v_events, 'anchors', v_anchors, 'upserted', v_upserted, 'absent', v_absent, 'deleted', v_deleted);
end
$$;

revoke execute on function public.log_scan(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.log_scan(text, jsonb, jsonb) to service_role;

notify pgrst, 'reload schema';

-- ledger (0031): the last statement
insert into public.schema_migrations (version, name, checksum) values ('0029', '0029_log_scan_rpc', '8ea9156d3160b05d57a9f89a1de03d8c1c1d37746c6b6cb2ed05856c978e4769') on conflict (version) do nothing;

-- ── verify (read-only; run after apply) ──────────────────────────────────────────────────────────────────────
-- -- a) one function, plpgsql, volatile, security invoker, search_path='' (1 row: f, v, {search_path=""})
-- select p.proname, l.lanname, p.prosecdef, p.provolatile, p.proconfig, pg_get_function_identity_arguments(p.oid)
--   from pg_proc p join pg_language l on l.oid = p.prolang
--  where p.pronamespace = 'public'::regnamespace and p.proname = 'log_scan';
-- -- b) execute: service_role only (expect f, f, f, t)
-- select has_function_privilege('anon', 'public.log_scan(text, jsonb, jsonb)', 'execute') as anon,
--        has_function_privilege('authenticated', 'public.log_scan(text, jsonb, jsonb)', 'execute') as authenticated,
--        has_function_privilege('public', 'public.log_scan(text, jsonb, jsonb)', 'execute') as public_,
--        has_function_privilege('service_role', 'public.log_scan(text, jsonb, jsonb)', 'execute') as service_role;
-- -- c) the append-only logs are still append-only for service_role (expect f for all four)
-- select has_table_privilege('service_role', 'public.edge_events', 'update') as ev_upd,
--        has_table_privilege('service_role', 'public.edge_events', 'delete') as ev_del,
--        has_table_privilege('service_role', 'public.calibration_events', 'update') as cev_upd,
--        has_table_privilege('service_role', 'public.calibration_anchors', 'delete') as can_del;
-- -- d) after a scan: no duplicate opened per id per minute in the last 48 h (0 rows)
-- select edge_id, date_trunc('minute', at) m, count(*) from public.edge_events
--  where kind = 'opened' and at > now() - interval '48 hours' group by 1, 2 having count(*) > 1;
