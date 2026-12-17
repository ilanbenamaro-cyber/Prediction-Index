-- 0022_deadline_cdf_kind_down.sql — reverse 0022: restore the 0007 kind check.
-- ⚠ Will fail if any markets row already has kind='deadline_cdf' (delete/recompute those first).

alter table public.markets drop constraint if exists markets_kind_check;
alter table public.markets
  add constraint markets_kind_check
  check (kind in ('threshold_ladder', 'binary', 'directional_touch', 'categorical'));
