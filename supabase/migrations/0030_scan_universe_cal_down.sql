-- 0030_scan_universe_cal_down.sql — reverse 0030: drop the calibration row table.
-- The code falls back to the combined layout (logged "UNIVERSE SPLIT OFF"). Until the next universe run (≤ 15 min)
-- the live chunks are structures-only, so the scan has no calibration candidates for that window.

drop table if exists public.scan_universe_cal;

notify pgrst, 'reload schema';

delete from public.schema_migrations where version = '0030';
