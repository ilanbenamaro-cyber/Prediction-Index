-- 0030_scan_universe_cal.sql — sharded universe + calibration out of the chunks (plan 2.3, BE P1-2).
--
-- The chunked universe (0018) held {structures, feeSchedules, events, cal} under ONE version. cal.candidates follow
-- live quotes and gamma adds/edits structured events every few minutes, so the version moved on every refresh and
-- every scan instance re-downloaded ≈ 3.7 MiB every 15 min. Now:
-- 1. scan_universe.manifest (new jsonb column): the ordered list of 64 structure shards (by a stable hash of the event
--    id) + one fee-schedules piece, each {version, sha256, chunks, gzBytes}. Pieces are content-addressed rows in
--    scan_universe_chunks (version 's-…' / 'f-…'); scan_universe.version is the manifest version. A universe run
--    writes only pieces not already stored (≈ 5–8 of 65 per run measured) and always re-stamps refreshed_at (the D30
--    freshness clock); a scan downloads only pieces it has not decoded yet.
-- 2. scan_universe_cal: {cal, calSuppressed} as ONE gzip+base64 text per universe (manifest) version (≈ 75 KB);
--    the scan reads it filtered to version <> cached, so an unchanged cal returns no row.
-- The cron keeps the live and the previous universe's pieces and cal rows. RLS on with no policies, every client
-- privilege revoked, explicit service_role grants (gotchas 1 and 2).
-- Deploy order is free: without this migration the code writes and reads the combined layout and logs
-- "UNIVERSE SPLIT OFF" loudly. Apply AFTER 0031 (the last statement writes the ledger row), as ONE unit in the SQL
-- editor to DEV, then PROD. Reversible via 0030_scan_universe_cal_down.sql. Verify block at the bottom.

create table if not exists public.scan_universe_cal (
  universe_version text primary key,
  version          text not null,
  sha256           text not null,
  data             text not null,
  written_at       timestamptz not null default now()
);

alter table public.scan_universe add column if not exists manifest jsonb;

alter table public.scan_universe_cal enable row level security;

revoke all on public.scan_universe_cal from public, anon, authenticated;
grant select, insert, update, delete on public.scan_universe_cal to service_role;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name, checksum) values ('0030', '0030_scan_universe_cal', '7763b3ffe96077ea493dfba67720e00f9fc26a0ed7afec7ec53792208868a276') on conflict (version) do nothing;

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- VERIFY (paste after applying; read-only)
--
-- -- a) table exists with RLS on and no policies (expect 1 row, rls = t, policies = 0)
-- select c.relname, c.relrowsecurity as rls,
--        (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
--   from pg_class c join pg_namespace n on n.oid = c.relnamespace
--  where n.nspname = 'public' and c.relname = 'scan_universe_cal';
--
-- -- b) grants: service_role only (expect sr = t and anon / authd / pub = f for every privilege)
-- select p, has_table_privilege('service_role', 'public.scan_universe_cal', p) as sr,
--        has_table_privilege('anon', 'public.scan_universe_cal', p) as anon,
--        has_table_privilege('authenticated', 'public.scan_universe_cal', p) as authd,
--        has_table_privilege('public', 'public.scan_universe_cal', p) as pub
--   from unnest(array['select', 'insert', 'update', 'delete']) p;
--
-- -- c) the manifest column (expect 1 row, jsonb)
-- select column_name, data_type from information_schema.columns
--  where table_schema = 'public' and table_name = 'scan_universe' and column_name = 'manifest';
--
-- -- d) after the next universe run (≤ 15 min): a manifest for the live version (64 shards), its cal row, ≤ 2 cal rows,
-- --    every manifest piece stored (missing_pieces = 0)
-- select u.version, u.refreshed_at, u.manifest->>'version' as manifest_version,
--        jsonb_array_length(u.manifest->'shards') as shards, c.version as cal_version, length(c.data) as cal_chars,
--        (select count(*) from public.scan_universe_cal) as cal_rows,
--        (select count(distinct version) from public.scan_universe_chunks) as chunk_versions,
--        (select count(*) from (select e->>'version' as v from jsonb_array_elements(u.manifest->'shards') e
--                               union select u.manifest->'fee'->>'version') m
--          where not exists (select 1 from public.scan_universe_chunks k where k.version = m.v)) as missing_pieces
--   from public.scan_universe u left join public.scan_universe_cal c on c.universe_version = u.version
--  where u.id = 1;
