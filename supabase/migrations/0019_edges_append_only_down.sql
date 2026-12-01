-- 0019_edges_append_only_down.sql — reverse 0019_edges_append_only.sql: restore 0017's grants.
--
-- 0017's explicit grants on these tables were select, insert to service_role (+ the sequence grant).
-- Those are re-asserted here. Default-privilege update/delete/truncate are deliberately NOT re-granted:
-- 0017 never granted them, and doing so would reopen the append-only hole.

grant select, insert on public.edge_events  to service_role;  -- append-only (0017)
grant select, insert on public.edge_anchors to service_role;  -- insert-once (0017)
grant usage, select on sequence public.edge_events_seq_seq to service_role;

notify pgrst, 'reload schema';
