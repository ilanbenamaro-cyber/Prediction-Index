-- 0031_schema_migrations.sql — the migration ledger: public.schema_migrations records which supabase/migrations files this
-- project has applied (CQ P2-8; SEC S-08 gate). Read by scripts/gates/verify-migrations.mjs (files vs ledger vs probes).
--
-- 1. The table: version (the NNNN prefix) primary key, name (the file stem), applied_at, checksum = sha256 of the
--    file with comments, whitespace and its own ledger statement removed (lib/migration-ledger.mjs
--    migrationChecksum). RLS on with no policies; every client privilege revoked; service_role may only SELECT
--    (migrations are applied as postgres in the SQL editor, which writes the rows; gotchas 1 and 2).
-- 2. The back-fill: ONE insert … select into this new table (not a mutation of existing rows, not O8). Each of
--    0001–0027 gets a row ONLY IF its probe object exists right now (to_regclass / pg_proc / pg_constraint /
--    pg_policies / has_table_privilege; the probe table is lib/migration-ledger.mjs PROBES), so the ledger never
--    claims a migration this project does not have. 0031 records itself. Re-running is a no-op (on conflict do
--    nothing), so applying 0023–0027 later and then re-running only this back-fill statement records them.
-- 3. Convention from here on (lint: test/migration-ledger.test.js): every migration NOT back-filled here
--    (0028–0030 and ≥ 0032) ENDS with
--      insert into public.schema_migrations (version, name, checksum) values ('NNNN', 'NNNN_name', '<sha256>')
--        on conflict (version) do nothing;
--    and its _down.sql ends with  delete from public.schema_migrations where version = 'NNNN';
--    Print both lines: node scripts/gates/verify-migrations.mjs --ledger-line supabase/migrations/NNNN_name.sql
-- Apply as ONE unit in the SQL editor to DEV, then PROD. Reversible via 0031_schema_migrations_down.sql. Verify block at the bottom.

-- 1. ledger table
create table if not exists public.schema_migrations (
  version    text primary key,
  name       text not null,
  applied_at timestamptz not null default now(),
  checksum   text
);

alter table public.schema_migrations enable row level security;

revoke all on public.schema_migrations from public, anon, authenticated;
revoke all on public.schema_migrations from service_role;
grant select on public.schema_migrations to service_role;

notify pgrst, 'reload schema';

-- 2. back-fill (generated from lib/migration-ledger.mjs; test/migration-ledger.test.js keeps it in sync)
insert into public.schema_migrations (version, name, checksum)
select v.version, v.name, v.checksum
from (values
  ('0001', '0001_phase2a', 'ff57c729b737860918bb42e40586148552ef85212bee591fc4d0169708f8eb4c', to_regclass('public.markets') is not null),
  ('0002', '0002_phase2b', '0b13ef64ca3f3ee2ff1be2f207e863de931ba1072ce919a6b6b33442a946c81e', to_regclass('public.organizations') is not null),
  ('0003', '0003_phase2b_auth', '638859648f1650e163af328dbabed2f3c80dc0d6d85d7c8bfcabc20e0e18a190', exists (select 1 from pg_catalog.pg_proc f where f.pronamespace = 'public'::regnamespace and f.proname = 'hook_restrict_signup_to_allowlist')),
  ('0004', '0004_phase2_binary', 'c6ab8012a8ea9cbc777a033ecc4c61a88b06fdef493414b47a000bcb5ccb8d33', exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = to_regclass('public.markets') and c.conname = 'markets_kind_check' and pg_catalog.pg_get_constraintdef(c.oid) like '%''binary''%')),
  ('0005', '0005_directional_touch', 'b47ac4ccd49bf1c5898aae93824d11fe478ad16088497bb00dedc31bdc920513', exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = to_regclass('public.markets') and c.conname = 'markets_kind_check' and pg_catalog.pg_get_constraintdef(c.oid) like '%''directional_touch''%')),
  ('0006', '0006_market_history', '37b70ee2bfa607b69d324f207cc0d6282240cd78a321139b9b0a162d3b56f7d0', to_regclass('public.market_history') is not null),
  ('0007', '0007_categorical', 'b0c1d108e4d68393a2cf8177614848f99bd9d0a3aeaf6d032e00189aa8d263df', exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = to_regclass('public.markets') and c.conname = 'markets_kind_check' and pg_catalog.pg_get_constraintdef(c.oid) like '%''categorical''%')),
  ('0008', '0008_backfill', '9a844c33ddb7db5672ed0acb32542fafe9d3207b5473907cdb1a15333cada8b7', exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.markets') and a.attname = 'backfill_status' and a.attnum > 0 and not a.attisdropped)),
  ('0009', '0009_snapshot_hour', '95a7baf55b6f32312ed7dd71ebaf69698ed687320d63c31e1590518e8b58c025', exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.market_history') and a.attname = 'snapshot_hour' and a.attnum > 0 and not a.attisdropped)),
  ('0010', '0010_confidence_split', '92c3989a19348ff956985e7882511f70228b6d7edfc588d0ead805774ae6ca58', exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.market_snapshots') and a.attname = 'reliability_score' and a.attnum > 0 and not a.attisdropped)),
  ('0011', '0011_market_latest_view_refresh', '08f6752395af8faefe7dd545e38058b505c1a37453ddfd4b35ed8a21031168db', exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.market_latest') and a.attname = 'reliability_score' and a.attnum > 0 and not a.attisdropped)),
  ('0012', '0012_invites_schema', '6ba530504b9da9c3073937d97dccee6aa43eebf1ed3e8977906434f46a6c9c9f', to_regclass('public.invite_codes') is not null),
  ('0013', '0013_invites_hook', 'ea691754601fbd42e26b79e9c16a322c8bd7d29aa7c9cfc71569c494928f7af2', exists (select 1 from pg_catalog.pg_proc f where f.pronamespace = 'public'::regnamespace and f.proname = 'rotate_org_join_code')),
  ('0014', '0014_invites_rls', 'ec142fcade9ac68af764accfd8d6fa45612d013315e587bc54080d4b5c210422', exists (select 1 from pg_catalog.pg_policies p where p.schemaname = 'public' and p.tablename = 'org_membership' and p.policyname = 'orgmem_select_self')),
  ('0015', '0015_cron_runs', 'eb4274734b49c80ea997ae779f18d7cead269533ff9c62c6c59a9f39ef464c87', to_regclass('public.cron_runs') is not null),
  ('0016', '0016_cron_runs_status', '014f7382174fde258346994c1abe5107864f15274499d101b12ad1530d1730e5', exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.cron_runs') and a.attname = 'status' and a.attnum > 0 and not a.attisdropped)),
  ('0017', '0017_edges', '5bdc34150a6d2f11ff8e08960a814c1ac9782f3ebf0d9e5738f8ccc1e6de6f27', to_regclass('public.edges_current') is not null),
  ('0018', '0018_universe_chunks', '6633ea9d96c3d8c1c158103a7daf39a4f41ac40d89e3e87b66c4d5068b80205c', to_regclass('public.scan_universe_chunks') is not null),
  ('0019', '0019_edges_append_only', '5eab57afc39ef0e650a271ceee5b301054a1cfc8c0ebf02a8d6ea83f58050c9e', (to_regclass('public.edge_events') is not null and not pg_catalog.has_table_privilege('service_role', to_regclass('public.edge_events'), 'DELETE'))),
  ('0020', '0020_calibration', 'e40e084bf8f5549bd04cd5046141661b325cc121c6e5bb8d8a367883991e72c0', to_regclass('public.calibration_samples') is not null),
  ('0021', '0021_signal_scores', '7fe93cf7b52a975b2549be00b421b12af0ca2e13268473c7fb0bfe5d454c6767', to_regclass('public.signal_scores') is not null),
  ('0022', '0022_deadline_cdf_kind', 'a13ae8ff180cd56ba473345d40dfad1dd013a40b6ba79a14cb7a76a95f0037e6', exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = to_regclass('public.markets') and c.conname = 'markets_kind_check' and pg_catalog.pg_get_constraintdef(c.oid) like '%''deadline_cdf''%')),
  ('0023', '0023_event_indexes', '2d531cf77b83907689473345735ea18990445e6cd96844c20d01161862232770', exists (select 1 from pg_catalog.pg_proc f where f.pronamespace = 'public'::regnamespace and f.proname = 'calibration_counts')),
  ('0024', '0024_signal_score_display', '4f667659be190fbdedc03d2d9989dde418e9e2c76c0ae5d1d3d2e0b675b8347e', to_regclass('public.signal_score_display') is not null),
  ('0025', '0025_harden_grants', '48015e43239abd42fb8c161de7074fdec0841fc0b64a4da6a8be8bf69e193f4c', exists (select 1 from pg_catalog.pg_proc f where f.pronamespace = 'public'::regnamespace and f.proname = 'grants_report')),
  ('0026', '0026_cron_heartbeat_lease', '475608585a311f346dad4afbcafa984b6eb3e1fb0d82317ce7ff266ef2cd206d', to_regclass('public.cron_heartbeat') is not null),
  ('0027', '0027_home_read_rpcs', '366b22420a31d6c44e0f6007c7cc9e5e00d42474adadad266252b1d8c873d86d', exists (select 1 from pg_catalog.pg_proc f where f.pronamespace = 'public'::regnamespace and f.proname = 'opened_counts')),
  ('0031', '0031_schema_migrations', 'a6ea314fc8d6846ba771dc09bdfa1172d425a27f77d82bf5fa4b01723d17e4b5', to_regclass('public.schema_migrations') is not null)
) as v(version, name, checksum, present)
where v.present
on conflict (version) do nothing;

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- VERIFY (paste after applying; read-only)
--
-- -- a) table exists, RLS on, no policies (expect 1 row: rls = t, policies = 0)
-- select c.relname, c.relrowsecurity as rls,
--        (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
--   from pg_class c join pg_namespace n on n.oid = c.relnamespace
--  where n.nspname = 'public' and c.relname = 'schema_migrations';
--
-- -- b) grants: service_role select only (expect sr t,f,f,f · anon/authd/pub all f)
-- select p, has_table_privilege('service_role', 'public.schema_migrations', p) as sr,
--        has_table_privilege('anon', 'public.schema_migrations', p) as anon,
--        has_table_privilege('authenticated', 'public.schema_migrations', p) as authd,
--        has_table_privilege('public', 'public.schema_migrations', p) as pub
--   from unnest(array['select', 'insert', 'update', 'delete']) p;
--
-- -- c) what the ledger claims (dev: 0001–0027 + 0031 = 28 rows; prod before 0023–0027: 0001–0022 + 0031 = 23)
-- select count(*) as rows, min(version), max(version), string_agg(version, ',' order by version) from public.schema_migrations;
--
-- -- d) then, from the repo root: node --env-file=.env.local scripts/gates/verify-migrations.mjs   (dev)
-- --                             node scripts/gates/verify-migrations.mjs --prod                (prod)
