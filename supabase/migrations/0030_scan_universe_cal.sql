-- 0030_scan_universe_cal.sql — calibration leaves the universe chunks (plan 2.3, BE P1-2).
--
-- The chunked universe (0018) held {structures, feeSchedules, events, cal}; cal.candidates are picked from live gamma
-- quotes, so the version moved on every refresh and every scan instance re-downloaded ≈ 3.9 MB every 15 min. Now
-- the chunks hold only {structures, feeSchedules} (version = sha of exactly those), and {cal, calSuppressed} sit
-- here as ONE gzip+base64 text per structures version (≈ 75 KB). The universe cron skips the chunk write when the
-- structures version is already live and only re-stamps scan_universe.refreshed_at (the D30 freshness clock).
-- The scan reads the pointer and this row every minute (filtered to version <> cached, so an unchanged cal returns
-- no row), and the chunks only when the structures version changed.
--
-- Rows are keyed by the structures version they belong to (cal.candidates index that version's feeSchedules); the
-- cron keeps the live and the previous version, like the chunks. RLS on with no policies, every client privilege
-- revoked, explicit service_role grants (gotchas 1 and 2).
-- Deploy order is free: without this table the code writes and reads the combined layout and logs
-- "UNIVERSE SPLIT OFF" loudly. Apply AFTER 0031 (the last statement writes the ledger row), as ONE unit in the SQL
-- editor to DEV, then PROD.
-- Reversible via 0030_scan_universe_cal_down.sql. Verify block at the bottom.

create table if not exists public.scan_universe_cal (
  structures_version text primary key,
  version            text not null,
  sha256             text not null,
  data               text not null,
  written_at         timestamptz not null default now()
);

alter table public.scan_universe_cal enable row level security;

revoke all on public.scan_universe_cal from public, anon, authenticated;
grant select, insert, update, delete on public.scan_universe_cal to service_role;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name, checksum) values ('0030', '0030_scan_universe_cal', '160cc21a83a45d88371daf5b27d72f5b87716c459985803d044621687126b5e2') on conflict (version) do nothing;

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
-- -- c) after the next universe run (≤ 15 min): one cal row for the live pointer version, ≤ 2 rows in all
-- select u.version, u.refreshed_at, c.version as cal_version, c.written_at, length(c.data) as cal_chars,
--        (select count(*) from public.scan_universe_cal) as cal_rows,
--        (select count(distinct version) from public.scan_universe_chunks) as chunk_versions
--   from public.scan_universe u left join public.scan_universe_cal c on c.structures_version = u.version
--  where u.id = 1;
