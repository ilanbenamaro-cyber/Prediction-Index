-- 0020_calibration_down.sql — reverse 0020_calibration.sql (drops every calibration table and the RPC).
drop function if exists public.calibration_aggregates();
drop table if exists public.calibration_anchors;
drop table if exists public.calibration_events;
drop table if exists public.calibration_current;
drop table if exists public.calibration_bins;
drop table if exists public.calibration_samples;
drop table if exists public.calibration_markets;

notify pgrst, 'reload schema';
