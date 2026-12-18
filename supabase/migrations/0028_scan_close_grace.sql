-- 0028_scan_close_grace.sql — close grace for flickering signals (plan ruling R2, PR 2.1; audit BE P1-6).
--
-- absent_scans: consecutive scans the id has been missing from (0 = seen at the last scan). 1..2 = kept current,
--   shown untradable ("missing at last scan"), nothing logged; the 3rd miss logs `closed` and deletes the row
--   (lib/edges-diff.mjs CLOSE_GRACE, lib/signal-log-store.mjs).
-- gaps: returns within the grace during the current spell (shown in the spell history).
-- Additive only: `add column if not exists … not null default 0` (no rewrite on PG ≥ 11; every existing row reads 0,
-- i.e. present). The code tolerates this migration being absent (42703 → SCAN GRACE OFF, old close-on-first-miss).
-- No new relation: grants are re-stated for the two tables only (idempotent; gotchas 1, 2), so verify-grants is unchanged.
-- Apply by hand to DEV, then PROD. Reversible via 0028_scan_close_grace_down.sql. Verify block at the bottom.

alter table public.edges_current
  add column if not exists absent_scans int not null default 0,
  add column if not exists gaps int not null default 0;
alter table public.calibration_current
  add column if not exists absent_scans int not null default 0,
  add column if not exists gaps int not null default 0;

alter table public.edges_current drop constraint if exists edges_current_absent_scans_nonneg;
alter table public.edges_current add constraint edges_current_absent_scans_nonneg check (absent_scans >= 0 and gaps >= 0);
alter table public.calibration_current drop constraint if exists calibration_current_absent_scans_nonneg;
alter table public.calibration_current add constraint calibration_current_absent_scans_nonneg check (absent_scans >= 0 and gaps >= 0);

revoke all on public.edges_current, public.calibration_current from public, anon, authenticated;
grant select, insert, update, delete on public.edges_current, public.calibration_current to service_role;

notify pgrst, 'reload schema';

-- ledger (0031): the last statement
insert into public.schema_migrations (version, name, checksum) values ('0028', '0028_scan_close_grace', '38a3503408bebc671bd24c3c6f1d104be489e2c1b0c8ec701bc5a2c54f047c05') on conflict (version) do nothing;

-- ── verify (read-only; run after apply) ──────────────────────────────────────────────────────────────────────
-- -- a) both columns on both tables: int, not null, default 0 (4 rows)
-- select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
--  where table_schema = 'public' and table_name in ('edges_current', 'calibration_current')
--    and column_name in ('absent_scans', 'gaps') order by 1, 2;
-- -- b) the checks exist (2 rows)
-- select conrelid::regclass, conname from pg_constraint where conname like '%_absent_scans_nonneg';
-- -- c) client roles hold nothing on either table (0 rows); service_role holds the four privileges (8 rows)
-- select table_name, grantee, privilege_type from information_schema.role_table_grants
--  where table_schema = 'public' and table_name in ('edges_current', 'calibration_current')
--    and grantee in ('anon', 'authenticated', 'public');
-- select table_name, privilege_type from information_schema.role_table_grants
--  where table_schema = 'public' and table_name in ('edges_current', 'calibration_current') and grantee = 'service_role'
--    and privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE');
-- -- d) after a few scans: absent rows are within the grace (max ≤ 2)
-- select 'edge' k, count(*) filter (where absent_scans > 0) absent, max(absent_scans) max_absent, sum(gaps) gaps from public.edges_current
-- union all
-- select 'cal', count(*) filter (where absent_scans > 0), max(absent_scans), sum(gaps) from public.calibration_current;
-- -- e) events per day (target ≤ 2,000 edge + cal after 48 h, from ≈ 10,200)
-- select date_trunc('day', at) d, count(*) from public.edge_events where at > now() - interval '3 days' group by 1 order by 1;
-- select date_trunc('day', at) d, count(*) from public.calibration_events where at > now() - interval '3 days' group by 1 order by 1;
