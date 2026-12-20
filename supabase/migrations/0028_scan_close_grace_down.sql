-- 0028_scan_close_grace_down.sql — reverse 0028: drop the close-grace columns and their checks.
-- Safe with the PR 2.1 code deployed: readCurrent sees 42703, logs SCAN GRACE OFF and closes on the first miss.
-- Rows that were absent at the time are simply current again; the next scan closes them if they are still missing.

alter table public.edges_current drop constraint if exists edges_current_absent_scans_nonneg;
alter table public.calibration_current drop constraint if exists calibration_current_absent_scans_nonneg;
alter table public.edges_current drop column if exists absent_scans, drop column if exists gaps;
alter table public.calibration_current drop column if exists absent_scans, drop column if exists gaps;

notify pgrst, 'reload schema';

delete from public.schema_migrations where version = '0028';
