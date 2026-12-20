-- 0024_signal_score_display_down.sql — reverse 0024: drop the counts RPC and the display table.
-- The code falls back to the full event-log read when either is missing (lib/record-page-read.mjs), loudly.

drop function if exists public.record_counts();
drop table if exists public.signal_score_display;

notify pgrst, 'reload schema';
