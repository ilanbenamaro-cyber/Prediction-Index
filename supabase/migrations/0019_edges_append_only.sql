-- 0019_edges_append_only.sql — ENFORCE the edge log's append-only / insert-once contract.
--
-- 0017 only granted select, insert on edge_events / edge_anchors to service_role, but Supabase's
-- default privileges can still hand update/delete/truncate on new public tables to anon,
-- authenticated and service_role (and service_role bypasses RLS). Revoke them explicitly so the log
-- cannot be rewritten by any API role; re-grant exactly select, insert to service_role. The sequence
-- grant (usage, select on edge_events_seq_seq) from 0017 is untouched.
-- Verify: scripts/gates/verify-edges-schema.mjs asserts a service-role DELETE on both tables is denied (42501).
-- Reversible via 0019_edges_append_only_down.sql.

revoke update, delete, truncate on public.edge_events, public.edge_anchors from anon, authenticated, service_role;

grant select, insert on public.edge_events  to service_role;  -- append-only
grant select, insert on public.edge_anchors to service_role;  -- insert-once

notify pgrst, 'reload schema';
