-- 0023_event_indexes.sql — read-path performance for the event logs and the Opportunities page.
--
-- 1. Indexes. The only event-log indexes were (edge_id, seq) / (signal_id, seq), so the home page's "opened in
--    the last 24 h" read (kind='opened' & at>=now-24h order by seq) and every count/page filtered by kind were
--    sequential scans of the whole log (seconds, and statement timeouts on counts). Partial (at) indexes serve the
--    24 h read; (kind, seq) indexes serve kind-filtered reads paged by seq (the score run's keyset pages).
--    Plain CREATE INDEX (not CONCURRENTLY): the SQL editor runs in a transaction; the tables are tens of thousands
--    of rows, so the brief lock is fine. Indexes do not touch the append-only REVOKEs of 0019/0020.
-- 2. List views. edges_list / calibration_list are the current tables WITHOUT the order-book witness (booksUsed),
--    which is the bulk of each row and is only needed on a detail page. The list's per-leg ask (booksUsed[i][0].price)
--    is precomputed as leg_asks (jsonb array, one entry per leg, null for an empty ladder) so the page never reads
--    booksUsed. The resize baselines (logged_edge / logged_signal) are never exposed. security_invoker = on
--    (gotcha 7), so RLS + grants of the caller apply; service_role only.
-- 3. calibration_counts(): the two exact counts the calibration refresh takes (calibration_samples, and
--    calibration_markets with n_samples > 0) in one round trip.
--
-- Explicit grants per gotchas 1 and 2 (revoke from public, anon, authenticated; grant to service_role).
-- Apply by hand to DEV, then PROD. Reversible via 0023_event_indexes_down.sql. Verify block at the bottom.

-- 1. indexes
create index if not exists edge_events_opened_at_idx        on public.edge_events (at)        where kind = 'opened';
create index if not exists calibration_events_opened_at_idx on public.calibration_events (at) where kind = 'opened';
create index if not exists edge_events_kind_seq_idx         on public.edge_events (kind, seq);
create index if not exists calibration_events_kind_seq_idx  on public.calibration_events (kind, seq);

-- 2. list views (no booksUsed, no logged_* baseline)
create or replace view public.edges_list with (security_invoker = on) as
  select c.id,
         c.edge - 'booksUsed' as edge,
         case when jsonb_typeof(c.edge -> 'booksUsed') = 'array' then
           (select coalesce(jsonb_agg(b -> 0 -> 'price' order by o), '[]'::jsonb)
              from jsonb_array_elements(c.edge -> 'booksUsed') with ordinality as t(b, o))
         end as leg_asks,
         c.first_seen_at,
         c.updated_at
  from public.edges_current c;

create or replace view public.calibration_list with (security_invoker = on) as
  select c.id,
         c.signal - 'booksUsed' as signal,
         c.first_seen_at,
         c.updated_at
  from public.calibration_current c;

revoke all on public.edges_list       from public, anon, authenticated;
revoke all on public.calibration_list from public, anon, authenticated;
grant select on public.edges_list       to service_role;
grant select on public.calibration_list to service_role;

-- 3. calibration counts in one call (twin of countSamples / countMarketsWithSamples in lib/calibration-store.mjs)
create or replace function public.calibration_counts()
returns table (samples bigint, markets_with_samples bigint)
language sql stable security invoker set search_path = ''
as $$
  select (select count(*) from public.calibration_samples)::bigint,
         (select count(*) from public.calibration_markets m where m.n_samples > 0)::bigint
$$;
revoke execute on function public.calibration_counts() from public, anon, authenticated;
grant execute on function public.calibration_counts() to service_role;

notify pgrst, 'reload schema';

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- VERIFY (paste after applying; every statement is read-only)
--
-- -- a) the 24 h opened read uses the partial index (expect "Index Scan ... edge_events_opened_at_idx" or a
-- --    Bitmap Index Scan on it; not "Seq Scan on edge_events")
-- explain analyze select seq, edge_id from public.edge_events
--   where kind = 'opened' and at >= now() - interval '24 hours' order by seq limit 1000;
-- explain analyze select seq, signal_id from public.calibration_events
--   where kind = 'opened' and at >= now() - interval '24 hours' order by seq limit 1000;
-- -- b) kind + seq keyset page (expect an index scan on *_kind_seq_idx)
-- explain analyze select seq from public.edge_events where kind in ('opened','resized') and seq > 0 order by seq limit 1000;
--
-- -- c) all four indexes exist
-- select indexname, indexdef from pg_indexes where schemaname = 'public'
--   and indexname in ('edge_events_opened_at_idx','calibration_events_opened_at_idx',
--                     'edge_events_kind_seq_idx','calibration_events_kind_seq_idx');          -- expect 4 rows
--
-- -- d) views: security_invoker on, no booksUsed / logged_* in their output
-- select c.relname, c.reloptions from pg_class c join pg_namespace n on n.oid = c.relnamespace
--   where n.nspname = 'public' and c.relname in ('edges_list','calibration_list');          -- {security_invoker=on}
-- select (select count(*) from public.edges_current) as cur, (select count(*) from public.edges_list) as list,
--        (select count(*) from public.edges_list where edge ? 'booksUsed') as leaked,         -- expect 0
--        (select count(*) from public.edges_list l join public.edges_current c using (id)
--          where jsonb_array_length(coalesce(l.leg_asks, '[]')) <> jsonb_array_length(coalesce(c.edge->'booksUsed','[]'))) as ask_len_mismatch, -- expect 0
--        (select count(*) from public.calibration_list where signal ? 'booksUsed') as cal_leaked; -- expect 0
-- select l.id, l.leg_asks, (select jsonb_agg(b->0->'price') from jsonb_array_elements(c.edge->'booksUsed') b) as from_books
--   from public.edges_list l join public.edges_current c using (id) limit 5;                -- columns equal
--
-- -- e) grants: service_role only (expect t, f, f, f for each object)
-- select o, has_table_privilege('service_role', o, 'select') as sr,
--        has_table_privilege('anon', o, 'select') as anon,
--        has_table_privilege('authenticated', o, 'select') as authd,
--        has_table_privilege('public', o, 'select') as pub
--   from unnest(array['public.edges_list','public.calibration_list']) o;
-- select has_function_privilege('service_role', 'public.calibration_counts()', 'execute') as sr,
--        has_function_privilege('anon', 'public.calibration_counts()', 'execute') as anon,
--        has_function_privilege('authenticated', 'public.calibration_counts()', 'execute') as authd;  -- t, f, f
--
-- -- f) RPC matches the two exact counts
-- select * from public.calibration_counts();
-- select (select count(*) from public.calibration_samples) as samples,
--        (select count(*) from public.calibration_markets where n_samples > 0) as markets_with_samples;  -- same row
