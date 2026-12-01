-- 0017_edges_down.sql — reverse 0017_edges.sql (anchors first: FK to edge_events).
drop table if exists public.edge_anchors;
drop index if exists public.edge_events_edge_id_idx;
drop table if exists public.edge_events;
drop table if exists public.scan_universe;
drop table if exists public.edges_current;

notify pgrst, 'reload schema';
