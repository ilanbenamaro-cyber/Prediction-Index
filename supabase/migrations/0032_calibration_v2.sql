-- 0032_calibration_v2.sql — calibration methodology v2 (plan 4.1; design notes/2026-12-quant-v2-design-active.md §4.1).
--
-- 1. calibration_aggregates_v2(p_bands numeric[]): bin aggregates computed from the stored sample PRICE (no
--    re-backfill; the stored v1 `band` column is not read and not changed). Samples priced <= 0.002 or >= 0.998 are
--    excluded (dead markets; the same literals as config.json tailExclusion, pinned by a hermetic test). The band is
--    width_bucket(price, p_bands) - 1 (lower bound inclusive; a price of exactly 1 joins the last band, as bandOf()).
--    One row per (category, band, horizon, split) for split in train | test | all ("all" merges the halves per
--    anchor date, so a date spanning the split is ONE cluster), with n, k, the integer price sum, and the anchor-date
--    cluster sums: clusters (G), sum_m2 (Σm²), sum_k2 (Σk²), sum_mk (Σmk), m = samples and k = YES on one anchor date.
--    JS (core/calibration/stats.js wilsonDeff) turns them into the clustered Wilson interval. Integers only, so the
--    bins version reproduces between Postgres and JS (aggregateSamplesV2 is the twin; verify-calibration compares).
-- 2. calibration_bin_flips: one row per bin whose live / not-live status changed in a monthly review build (or one per
--    live bin in the first v2 build, reason 'baseline'). Insert-only for service_role (the 0019 pattern): update,
--    delete and truncate revoked. unique (bins_version, bin_key) makes a retried build's insert a no-op
--    (ON CONFLICT DO NOTHING needs only INSERT).
--
-- RLS on, no policies; every client privilege revoked (gotcha 2); explicit service_role grants on the table AND the
-- sequence (gotcha 1). Deploy order is free: without this migration the refresh logs "CALIBRATION V2 RPC MISSING" and
-- builds v1 bins as before. Apply AFTER 0031 (the last statement writes the ledger row), as ONE unit in the SQL editor
-- to DEV, then PROD. Reversible via 0032_calibration_v2_down.sql. Verify block at the bottom.

create table if not exists public.calibration_bin_flips (
  id           bigserial primary key,
  bin_key      text not null,
  old_status   text check (old_status in ('live', 'unconfirmed', 'collecting')),
  new_status   text not null check (new_status in ('live', 'unconfirmed', 'collecting')),
  reason       text not null check (reason in ('baseline', 'bias_confirmed', 'n_below_min', 'bias_not_repeated')),
  bins_version text not null,
  built_at     timestamptz not null,
  logged_at    timestamptz not null default now(),
  unique (bins_version, bin_key)
);
create index if not exists calibration_bin_flips_bin_key_idx on public.calibration_bin_flips (bin_key, built_at);

alter table public.calibration_bin_flips enable row level security;

revoke all on public.calibration_bin_flips from public, anon, authenticated;
revoke update, delete, truncate on public.calibration_bin_flips from service_role;
grant select, insert on public.calibration_bin_flips to service_role;
grant usage, select on sequence public.calibration_bin_flips_id_seq to service_role;

create or replace function public.calibration_aggregates_v2(p_bands numeric[])
returns table (category text, band int, horizon text, split text, n bigint, k bigint, sum_price_micros bigint,
               clusters bigint, sum_m2 bigint, sum_k2 bigint, sum_mk bigint)
language plpgsql stable security invoker set search_path = ''
as $$
#variable_conflict use_column
declare
  nb int := coalesce(array_length(p_bands, 1), 0);
begin
  if nb < 2 or p_bands[1] <> 0 or p_bands[nb] <> 1
     or exists (select 1 from generate_subscripts(p_bands, 1) as g(i) where g.i > 1 and p_bands[g.i] <= p_bands[g.i - 1]) then
    raise exception 'calibration_aggregates_v2: p_bands must rise strictly from 0 to 1, got %', p_bands;
  end if;
  return query
  with s as (
    select x.category as cat, x.horizon as hz, x.split as sp, x.anchor_date as ad, x.outcome as yes,
           round(x.price * 1000000)::bigint as micros,
           least(width_bucket(x.price, p_bands), nb - 1) - 1 as bd
    from public.calibration_samples x
    where x.price > 0.002 and x.price < 0.998
  ), per_split as (
    select s.cat, s.bd, s.hz, s.sp, s.ad, count(*)::bigint as m, sum(s.yes)::bigint as kk, sum(s.micros)::bigint as spm
    from s
    group by s.cat, s.bd, s.hz, s.sp, s.ad
  ), merged as (
    select p.cat, p.bd, p.hz, 'all'::text as sp, p.ad, sum(p.m)::bigint as m, sum(p.kk)::bigint as kk, sum(p.spm)::bigint as spm
    from per_split p
    group by p.cat, p.bd, p.hz, p.ad
  ), u as (
    select a.cat, a.bd, a.hz, a.sp, a.ad, a.m, a.kk, a.spm from per_split a
    union all
    select b.cat, b.bd, b.hz, b.sp, b.ad, b.m, b.kk, b.spm from merged b
  )
  select u.cat, u.bd::int, u.hz, u.sp,
         sum(u.m)::bigint, sum(u.kk)::bigint, sum(u.spm)::bigint,
         count(*)::bigint, sum(u.m * u.m)::bigint, sum(u.kk * u.kk)::bigint, sum(u.m * u.kk)::bigint
  from u
  group by u.cat, u.bd, u.hz, u.sp;
end;
$$;
revoke execute on function public.calibration_aggregates_v2(numeric[]) from public, anon, authenticated;
grant execute on function public.calibration_aggregates_v2(numeric[]) to service_role;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name, checksum) values ('0032', '0032_calibration_v2', '5cf345e41bfc2d105651fb1d10b327b2c1678d9fef27598904696a93ea35234d') on conflict (version) do nothing;

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- VERIFY (paste after applying; every statement is read-only)
--
-- -- a) flips table: RLS on, no policies (expect 1 row, rls = t, policies = 0)
-- select c.relname, c.relrowsecurity as rls,
--        (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
--   from pg_class c join pg_namespace n on n.oid = c.relnamespace
--  where n.nspname = 'public' and c.relname = 'calibration_bin_flips';
--
-- -- b) grants: service_role select + insert only; no client privilege (expect sr = t only for select/insert)
-- select p, has_table_privilege('service_role', 'public.calibration_bin_flips', p) as sr,
--        has_table_privilege('anon', 'public.calibration_bin_flips', p) as anon,
--        has_table_privilege('authenticated', 'public.calibration_bin_flips', p) as authd
--   from unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p;
-- select has_sequence_privilege('service_role', 'public.calibration_bin_flips_id_seq', 'usage') as seq_usage;
--
-- -- c) the RPC: service_role only (expect sr = t, anon = f, authd = f)
-- select has_function_privilege('service_role', 'public.calibration_aggregates_v2(numeric[])', 'execute') as sr,
--        has_function_privilege('anon', 'public.calibration_aggregates_v2(numeric[])', 'execute') as anon,
--        has_function_privilege('authenticated', 'public.calibration_aggregates_v2(numeric[])', 'execute') as authd;
--
-- -- d) the RPC runs on the v2 bands; train + test = all per bin; the tails are excluded (expect mismatched = 0,
-- --    total_all = in_range)
-- with a as (select * from public.calibration_aggregates_v2(array[0,.01,.02,.03,.05,.075,.1,.2,.3,.4,.5,.6,.7,.8,.9,.925,.95,.97,.98,.99,1]::numeric[]))
-- select (select count(*) from a) as rows,
--        (select sum(n) from a where split = 'all') as total_all,
--        (select count(*) from public.calibration_samples where price > 0.002 and price < 0.998) as in_range,
--        (select count(*) from public.calibration_samples where price <= 0.002 or price >= 0.998) as tails_excluded,
--        (select count(*) from (select category, band, horizon, sum(n) filter (where split <> 'all') as halves,
--                                      sum(n) filter (where split = 'all') as merged
--                                 from a group by 1, 2, 3) t where halves is distinct from merged) as mismatched;
--
-- -- e) bad bands are refused (expect ERROR: calibration_aggregates_v2: p_bands must rise strictly from 0 to 1)
-- -- select * from public.calibration_aggregates_v2(array[0, .5, .4, 1]::numeric[]);
