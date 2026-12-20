-- 0023_event_indexes_down.sql — reverse 0023: drop the RPC, the list views and the four event-log indexes.
-- Drop any code that reads edges_list / calibration_list / calibration_counts() first.

drop function if exists public.calibration_counts();
drop view if exists public.calibration_list;
drop view if exists public.edges_list;
drop index if exists public.calibration_events_kind_seq_idx;
drop index if exists public.edge_events_kind_seq_idx;
drop index if exists public.calibration_events_opened_at_idx;
drop index if exists public.edge_events_opened_at_idx;

notify pgrst, 'reload schema';
