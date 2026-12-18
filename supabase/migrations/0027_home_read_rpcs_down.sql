-- 0027_home_read_rpcs_down.sql — reverse 0027: drop the two RPCs and restore 0023's list views (booksUsed removed only).
-- The views are dropped and re-created (CREATE OR REPLACE cannot drop 0027's packed column), so the grants are re-run.
-- The code falls back to the old reads on its own (loud OPPORTUNITIES FALLBACK) when the RPCs / packed are missing.

drop function if exists public.opened_counts(timestamptz);
drop function if exists public.calibration_bins_summary();
drop view if exists public.calibration_list;
drop view if exists public.edges_list;

create view public.edges_list with (security_invoker = on) as
  select c.id,
         c.edge - 'booksUsed' as edge,
         case when jsonb_typeof(c.edge -> 'booksUsed') = 'array' then
           (select coalesce(jsonb_agg(b -> 0 -> 'price' order by o), '[]'::jsonb)
              from jsonb_array_elements(c.edge -> 'booksUsed') with ordinality as t(b, o))
         end as leg_asks,
         c.first_seen_at,
         c.updated_at
  from public.edges_current c;

create view public.calibration_list with (security_invoker = on) as
  select c.id,
         c.signal - 'booksUsed' as signal,
         c.first_seen_at,
         c.updated_at
  from public.calibration_current c;

revoke all on public.edges_list       from public, anon, authenticated;
revoke all on public.calibration_list from public, anon, authenticated;
grant select on public.edges_list       to service_role;
grant select on public.calibration_list to service_role;

notify pgrst, 'reload schema';
