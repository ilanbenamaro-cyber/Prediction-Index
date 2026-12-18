-- 0027_home_read_rpcs.sql — the home page's Opportunities read under 0.15 MiB per uncached read (≈ 0.48 MiB on prod
-- with 0023 alone; estimated ≈ 0.12 MiB after this migration).
--
-- Needs 0023 applied first (its partial indexes serve opened_counts; the views below replace 0023's).
-- 1. opened_counts(p_since): the 24 h `opened` count per CURRENT id, grouped in SQL, instead of ≈ 1,400 event rows
--    counted in JS. Only ids still in edges_current / calibration_current are returned: the page looks counts up by
--    listed id only, so the rest were dead weight. The filter `kind = 'opened' and at >= p_since` is 0023's partial
--    index predicate (edge_events_opened_at_idx / calibration_events_opened_at_idx).
-- 2. calibration_bins_summary(): the latest bins row's version, market count and status counts (live / collecting /
--    unconfirmed: lib/opportunities-format.mjs binsSummary) instead of the ≈ 90 KB bins JSON.
-- 3. edges_list / calibration_list: the payload reduced to the keys the list renders (lib/opportunities-list-read.mjs
--    EDGE_KEYS / LEG_KEYS / SIGNAL_KEYS / BIN_KEYS; the JS twins projectEdge / projectSignal). Present keys are kept
--    as they are (a JSON null stays null), absent keys stay absent. 0023's columns keep their order and types (gotcha
--    7: CREATE OR REPLACE keeps them), so the PR 1.4 code still reads them; leg_asks is 0023's expression unchanged.
--    NEW last column `packed` (json, what the list reads): the same fields as compact key-less tuples, because key
--    names and jsonb's ", " / ": " spacing were ~1/3 of the bytes. An object becomes [mask, v1, …, vN] over its key
--    list in order, bit i of mask set = key i absent (slot null); edge.legs is an array of leg tuples, signal.bin a
--    bin tuple; a non-object stays as it is. JS twins packEdge / packSignal, decoders unpackEdge / unpackSignal.
--
-- All objects: security invoker, empty search_path (functions), service_role only (gotchas 1 and 2).
-- Apply by hand to DEV, then PROD (after 0023). Reversible via 0027_home_read_rpcs_down.sql. Verify block at the bottom.

-- 1. opened counts
create or replace function public.opened_counts(p_since timestamptz)
returns table (kind text, id text, n bigint)
language sql stable security invoker set search_path = ''
as $$
  select 'edge'::text, e.edge_id, count(*)::bigint
    from public.edge_events e
   where e.kind = 'opened' and e.at >= p_since
     and exists (select 1 from public.edges_current c where c.id = e.edge_id)
   group by e.edge_id
  union all
  select 'calibration'::text, e.signal_id, count(*)::bigint
    from public.calibration_events e
   where e.kind = 'opened' and e.at >= p_since
     and exists (select 1 from public.calibration_current c where c.id = e.signal_id)
   group by e.signal_id
$$;
revoke execute on function public.opened_counts(timestamptz) from public, anon, authenticated;
grant execute on function public.opened_counts(timestamptz) to service_role;

-- 2. bins summary (twin of binsSummary: count of bins whose status is live / collecting / unconfirmed)
create or replace function public.calibration_bins_summary()
returns table (version text, market_count int, live bigint, collecting bigint, unconfirmed bigint)
language sql stable security invoker set search_path = ''
as $$
  select b.version, b.market_count,
         count(*) filter (where x.bin ->> 'status' = 'live')::bigint,
         count(*) filter (where x.bin ->> 'status' = 'collecting')::bigint,
         count(*) filter (where x.bin ->> 'status' = 'unconfirmed')::bigint
    from (select cb.version, cb.market_count, cb.bins from public.calibration_bins cb order by cb.built_at desc limit 1) b
    left join lateral jsonb_array_elements(case when jsonb_typeof(b.bins) = 'array' then b.bins else '[]'::jsonb end) as x(bin) on true
   group by b.version, b.market_count
$$;
revoke execute on function public.calibration_bins_summary() from public, anon, authenticated;
grant execute on function public.calibration_bins_summary() to service_role;

-- 3. narrowed list views (0023's columns id, edge, leg_asks, first_seen_at, updated_at / id, signal, first_seen_at,
--    updated_at, unchanged in order and type, then the new packed column)
create or replace view public.edges_list with (security_invoker = on) as
  select c.id,
         case when jsonb_typeof(c.edge) = 'object' then
           (select coalesce(jsonb_object_agg(k,
                     case when k = 'legs' and jsonb_typeof(v) = 'array' then
                       (select coalesce(jsonb_agg(
                                  case when jsonb_typeof(l) = 'object' then
                                    (select coalesce(jsonb_object_agg(lk, lv), '{}'::jsonb)
                                       from jsonb_each(l) as y(lk, lv)
                                      where lk in ('side', 'question', 'slug'))
                                  else l end
                                  order by o), '[]'::jsonb)
                          from jsonb_array_elements(v) with ordinality as t(l, o))
                     else v end), '{}'::jsonb)
              from jsonb_each(c.edge) as x(k, v)
             where k in ('id', 'family', 'eventTitle', 'eventSlug', 'legs', 'net', 'netPerShare', 'shares',
                         'perShareCost', 'daysToResolution', 'annualized', 'tradable', 'computedAt', 'reason'))
         else c.edge end as edge,
         case when jsonb_typeof(c.edge -> 'booksUsed') = 'array' then
           (select coalesce(jsonb_agg(b -> 0 -> 'price' order by o), '[]'::jsonb)
              from jsonb_array_elements(c.edge -> 'booksUsed') with ordinality as t(b, o))
         end as leg_asks,
         c.first_seen_at,
         c.updated_at,
         case when jsonb_typeof(c.edge) = 'object' then
           (select array_to_json(
                     array[to_json(bit_or(case when c.edge ? k.key then 0::bigint else 1::bigint << (k.i::int - 1) end))]
                     || array_agg(
                          case when not (c.edge ? k.key) then 'null'::json
                               when k.key = 'legs' and jsonb_typeof(c.edge -> 'legs') = 'array' then
                                 (select coalesce(array_to_json(array_agg(
                                           case when jsonb_typeof(l) = 'object' then
                                             (select array_to_json(
                                                       array[to_json(bit_or(case when l ? lk.key then 0::bigint else 1::bigint << (lk.i::int - 1) end))]
                                                       || array_agg(coalesce((l -> lk.key)::json, 'null'::json) order by lk.i))
                                                from unnest(array['side', 'question', 'slug']) with ordinality as lk(key, i))
                                           else l::json end
                                           order by o)), '[]'::json)
                                    from jsonb_array_elements(c.edge -> 'legs') with ordinality as t(l, o))
                               else (c.edge -> k.key)::json end
                          order by k.i))
              from unnest(array['id', 'family', 'eventTitle', 'eventSlug', 'legs', 'net', 'netPerShare', 'shares',
                                'perShareCost', 'daysToResolution', 'annualized', 'tradable', 'computedAt', 'reason'])
                   with ordinality as k(key, i))
         else c.edge::json end as packed
  from public.edges_current c;

create or replace view public.calibration_list with (security_invoker = on) as
  select c.id,
         case when jsonb_typeof(c.signal) = 'object' then
           (select coalesce(jsonb_object_agg(k,
                     case when k = 'bin' and jsonb_typeof(v) = 'object' then
                       (select coalesce(jsonb_object_agg(bk, bv), '{}'::jsonb)
                          from jsonb_each(v) as y(bk, bv)
                         where bk in ('rate', 'lo', 'hi', 'n'))
                     else v end), '{}'::jsonb)
              from jsonb_each(c.signal) as x(k, v)
             where k in ('id', 'marketId', 'question', 'groupItemTitle', 'eventTitle', 'eventSlug', 'slug',
                         'side', 'ask', 'bin', 'binKey', 'binsVersion', 'evPerShare', 'shares', 'perShareCost',
                         'daysToEnd', 'tradable', 'computedAt', 'reason'))
         else c.signal end as signal,
         c.first_seen_at,
         c.updated_at,
         case when jsonb_typeof(c.signal) = 'object' then
           (select array_to_json(
                     array[to_json(bit_or(case when c.signal ? k.key then 0::bigint else 1::bigint << (k.i::int - 1) end))]
                     || array_agg(
                          case when not (c.signal ? k.key) then 'null'::json
                               when k.key = 'bin' and jsonb_typeof(c.signal -> 'bin') = 'object' then
                                 (select array_to_json(
                                           array[to_json(bit_or(case when (c.signal -> 'bin') ? bk.key then 0::bigint else 1::bigint << (bk.i::int - 1) end))]
                                           || array_agg(coalesce((c.signal -> 'bin' -> bk.key)::json, 'null'::json) order by bk.i))
                                    from unnest(array['rate', 'lo', 'hi', 'n']) with ordinality as bk(key, i))
                               else (c.signal -> k.key)::json end
                          order by k.i))
              from unnest(array['id', 'marketId', 'question', 'groupItemTitle', 'eventTitle', 'eventSlug', 'slug',
                                'side', 'ask', 'bin', 'binKey', 'binsVersion', 'evPerShare', 'shares', 'perShareCost',
                                'daysToEnd', 'tradable', 'computedAt', 'reason'])
                   with ordinality as k(key, i))
         else c.signal::json end as packed
  from public.calibration_current c;

revoke all on public.edges_list       from public, anon, authenticated;
revoke all on public.calibration_list from public, anon, authenticated;
grant select on public.edges_list       to service_role;
grant select on public.calibration_list to service_role;

notify pgrst, 'reload schema';

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- VERIFY (paste after applying; every statement is read-only)
--
-- -- a) objects: functions security invoker + empty search_path; views security_invoker on
-- select p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   where n.nspname = 'public' and p.proname in ('opened_counts', 'calibration_bins_summary');   -- f, {search_path=""}
-- select c.relname, c.reloptions from pg_class c join pg_namespace n on n.oid = c.relnamespace
--   where n.nspname = 'public' and c.relname in ('edges_list', 'calibration_list');            -- {security_invoker=on}
-- -- b) grants: service_role only (t, f, f)
-- select f, has_function_privilege('service_role', f, 'execute') as sr, has_function_privilege('anon', f, 'execute') as anon,
--        has_function_privilege('authenticated', f, 'execute') as authd
--   from unnest(array['public.opened_counts(timestamptz)', 'public.calibration_bins_summary()']) f;
-- select o, has_table_privilege('service_role', o, 'select') as sr, has_table_privilege('anon', o, 'select') as anon,
--        has_table_privilege('authenticated', o, 'select') as authd
--   from unnest(array['public.edges_list', 'public.calibration_list']) o;
-- -- c) opened_counts equals the old JS count (restricted to current ids): expect 0 rows
-- (select 'edge' as kind, e.edge_id as id, count(*) as n from public.edge_events e join public.edges_current c on c.id = e.edge_id
--   where e.kind = 'opened' and e.at >= now() - interval '24 hours' group by e.edge_id
--  union all
--  select 'calibration', e.signal_id, count(*) from public.calibration_events e join public.calibration_current c on c.id = e.signal_id
--   where e.kind = 'opened' and e.at >= now() - interval '24 hours' group by e.signal_id)
-- except select * from public.opened_counts(now() - interval '24 hours');
-- -- d) bins summary equals a direct count
-- select * from public.calibration_bins_summary();
-- select version, market_count, (select count(*) from jsonb_array_elements(bins) x where x ->> 'status' = 'live') as live,
--        (select count(*) from jsonb_array_elements(bins) x where x ->> 'status' = 'collecting') as collecting,
--        (select count(*) from jsonb_array_elements(bins) x where x ->> 'status' = 'unconfirmed') as unconfirmed
--   from public.calibration_bins order by built_at desc limit 1;                                 -- same row
-- -- e) views: same row counts, only the listed keys, leg_asks unchanged
-- select (select count(*) from public.edges_current) as cur, (select count(*) from public.edges_list) as list,
--        (select count(*) from public.edges_list where edge ?| array['booksUsed', 'booksSha256', 'eventId']) as leaked,      -- 0
--        (select count(*) from public.edges_list l, jsonb_array_elements(l.edge -> 'legs') g where g ? 'token') as leg_leaked, -- 0
--        (select count(*) from public.calibration_list where signal ?| array['booksUsed', 'feeInfo', 'token']) as cal_leaked, -- 0
--        (select max(pg_column_size(edge)) from public.edges_list) as edge_max_bytes;
-- -- e2) packed decodes to the projected object: spot-check a few rows by eye (mask 0 = every key present)
-- select l.edge -> 'id' as id, l.packed -> 0 as mask, l.packed -> 1 as packed_id, json_array_length(l.packed) as slots  -- slots = 15
--   from public.edges_list l limit 5;
-- select l.signal -> 'id' as id, l.packed -> 0 as mask, l.packed -> 1 as packed_id, json_array_length(l.packed) as slots -- slots = 20
--   from public.calibration_list l limit 5;
-- -- f) the bytes the list now reads (compare with the same sums over edges_current.edge / calibration_current.signal)
-- select (select sum(octet_length(packed::text)) from public.edges_list) as edges_packed_bytes,
--        (select sum(octet_length(packed::text)) from public.calibration_list) as cal_packed_bytes,
--        (select sum(octet_length(edge::text)) from public.edges_list) as edges_list_bytes,
--        (select sum(octet_length(signal::text)) from public.calibration_list) as cal_list_bytes,
--        (select sum(octet_length(edge::text)) from public.edges_current) as edges_current_bytes,
--        (select sum(octet_length(signal::text)) from public.calibration_current) as cal_current_bytes;
-- -- g) the 24 h opened read still uses the partial index (Index / Bitmap Index Scan on *_opened_at_idx)
-- explain analyze select * from public.opened_counts(now() - interval '24 hours');
