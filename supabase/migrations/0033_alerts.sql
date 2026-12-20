-- 0033_alerts.sql — Alerts v1 (plan 6.2): per-user alert rules and the in-app alert outbox.
--
-- 1. alert_rules: one row per rule a user sets. kind = what fires it (lib/alerts/rules.mjs RULE_KINDS):
--    edge (new tradable guaranteed edge >= $X and >= Y %/yr), signal (new statistical signal >= $X),
--    order_break (a tradable guaranteed edge on a deadline ladder the user watches, D37), move (a watched market moved
--    >= N pp between two snapshot captures), scored (a counted signal got its score, D35). params = that kind's
--    thresholds and delivery choices, validated by lib/alerts/rules.mjs parseRuleParams (a JSON object, <= 2000 bytes).
-- 2. alert_outbox: one row per alert, written only by the crons (service role) at the end of /api/scan, /api/score and
--    /api/snapshot. unique (rule_id, dedupe_key) is the dedupe: dedupe_key = signal id + the event (the open episode,
--    the score row, the snapshot capture), so a re-run inserts nothing (ON CONFLICT DO NOTHING). Every payload carries
--    asOf, booksSha256 and link (check constraint). Deleting a rule keeps its alerts (rule_id set null).
--
-- RLS on both, per user (user_id = auth.uid()). authenticated: select / insert / delete its own rules and update only
-- (enabled, params); select its own alerts and update only read_at. Every other client privilege is revoked first
-- (gotcha 2: dev and prod default privileges differ); explicit service_role grants (gotcha 1). uuid keys: no sequence.
-- Deploy order is free: without these tables the crons log "ALERTS OFF" once per run and carry on, and /alerts says
-- alerts are not set up yet. Apply AFTER 0032 (the last statement writes the ledger row), as ONE unit in the SQL
-- editor to DEV, then PROD. Reversible via 0033_alerts_down.sql. Verify block at the bottom.

create table if not exists public.alert_rules (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  kind       text not null check (kind in ('edge', 'signal', 'order_break', 'move', 'scored')),
  params     jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object' and octet_length(params::text) <= 2000),
  enabled    boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists alert_rules_user_idx on public.alert_rules (user_id, created_at);
create index if not exists alert_rules_enabled_kind_idx on public.alert_rules (kind) where enabled;

create table if not exists public.alert_outbox (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  rule_id     uuid references public.alert_rules(id) on delete set null,
  dedupe_key  text not null check (length(dedupe_key) between 1 and 300),
  signal_id   text not null check (length(signal_id) between 1 and 200),
  signal_kind text not null check (signal_kind in ('edge', 'calibration', 'market', 'score')),
  payload     jsonb not null check (jsonb_typeof(payload) = 'object' and payload ? 'asOf' and payload ? 'booksSha256' and payload ? 'link'),
  created_at  timestamptz not null default now(),
  read_at     timestamptz,
  unique (rule_id, dedupe_key)
);
create index if not exists alert_outbox_user_created_idx on public.alert_outbox (user_id, created_at desc);
create index if not exists alert_outbox_unread_idx on public.alert_outbox (user_id) where read_at is null;

alter table public.alert_rules enable row level security;
alter table public.alert_outbox enable row level security;

revoke all on public.alert_rules, public.alert_outbox from public, anon, authenticated;
grant select, insert, delete on public.alert_rules to authenticated;
grant update (enabled, params) on public.alert_rules to authenticated;
grant select on public.alert_outbox to authenticated;
grant update (read_at) on public.alert_outbox to authenticated;
grant select, insert, update, delete on public.alert_rules to service_role;
grant select, insert, update, delete on public.alert_outbox to service_role;

create policy alert_rules_select_own on public.alert_rules
  for select to authenticated using ( user_id = (select auth.uid()) );
create policy alert_rules_insert_own on public.alert_rules
  for insert to authenticated with check ( user_id = (select auth.uid()) );
create policy alert_rules_update_own on public.alert_rules
  for update to authenticated using ( user_id = (select auth.uid()) ) with check ( user_id = (select auth.uid()) );
create policy alert_rules_delete_own on public.alert_rules
  for delete to authenticated using ( user_id = (select auth.uid()) );

create policy alert_outbox_select_own on public.alert_outbox
  for select to authenticated using ( user_id = (select auth.uid()) );
create policy alert_outbox_update_own on public.alert_outbox
  for update to authenticated using ( user_id = (select auth.uid()) ) with check ( user_id = (select auth.uid()) );

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name, checksum) values ('0033', '0033_alerts', '52c5a45e7c4d01fec920e299e8cb0a72752cc115d2d46d434fb0ff07c1bc58f2') on conflict (version) do nothing;

-- ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- VERIFY (paste after applying; every statement is read-only)
--
-- -- a) both tables: RLS on, the policies (expect alert_rules: rls t, 4 policies; alert_outbox: rls t, 2 policies)
-- select c.relname, c.relrowsecurity as rls,
--        (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
--   from pg_class c join pg_namespace n on n.oid = c.relnamespace
--  where n.nspname = 'public' and c.relname in ('alert_rules', 'alert_outbox') order by 1;
--
-- -- b) table privileges (expect anon f everywhere; authenticated: rules select/insert/delete t, update f;
-- --    outbox select t, insert/update/delete f; service_role t everywhere)
-- select t, p, has_table_privilege('anon', 'public.' || t, p) as anon,
--        has_table_privilege('authenticated', 'public.' || t, p) as authd,
--        has_table_privilege('service_role', 'public.' || t, p) as sr
--   from unnest(array['alert_rules', 'alert_outbox']) as t, unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) as p
--  order by 1, 2;
--
-- -- c) column update grants for authenticated (expect rules: enabled t, params t, kind f, user_id f;
-- --    outbox: read_at t, payload f, user_id f)
-- select 'alert_rules' as t, c, has_column_privilege('authenticated', 'public.alert_rules', c, 'UPDATE') as upd
--   from unnest(array['enabled', 'params', 'kind', 'user_id']) as c
-- union all
-- select 'alert_outbox', c, has_column_privilege('authenticated', 'public.alert_outbox', c, 'UPDATE')
--   from unnest(array['read_at', 'payload', 'user_id']) as c;
--
-- -- d) the dedupe key and the payload check exist (expect 2 rows: a unique and a check constraint)
-- select conname, contype from pg_constraint
--  where conrelid = 'public.alert_outbox'::regclass and contype in ('u', 'c') and conname in ('alert_outbox_rule_id_dedupe_key_key', 'alert_outbox_payload_check')
--  order by 1;
--
-- -- e) the ledger row (expect 1 row, checksum as in the insert above)
-- select version, name, checksum from public.schema_migrations where version = '0033';
