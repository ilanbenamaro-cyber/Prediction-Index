-- 0032_calibration_v2_down.sql — reverse 0032: drop the v2 aggregates RPC and the bin-flip log.
-- The code keeps running: the refresh logs "CALIBRATION V2 RPC MISSING" and builds v1 bins; the gate then fails on a
-- v2 latest bins row until the next (v1) build replaces it. Dropping the flip log loses the status history for good:
-- export it first if it must be kept.

drop function if exists public.calibration_aggregates_v2(numeric[]);
drop table if exists public.calibration_bin_flips;

notify pgrst, 'reload schema';

delete from public.schema_migrations where version = '0032';
