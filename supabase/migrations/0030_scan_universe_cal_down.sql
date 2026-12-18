-- 0030_scan_universe_cal_down.sql — reverse 0030: drop the calibration row table and the manifest column.
-- The code falls back to the combined layout (logged "UNIVERSE SPLIT OFF"). Until the next universe run (≤ 15 min)
-- the pointer names a sharded universe the combined reader cannot load, so the scan aborts loudly for that window.

drop table if exists public.scan_universe_cal;
alter table public.scan_universe drop column if exists manifest;

notify pgrst, 'reload schema';

delete from public.schema_migrations where version = '0030';
