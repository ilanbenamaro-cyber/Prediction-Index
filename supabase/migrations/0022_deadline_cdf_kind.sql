-- 0022_deadline_cdf_kind.sql — allow proven deadline ladders in the catalog (time-CDF phase 1).
--
-- A board whose nesting is proven by its rules text ("X by date1 … daten") now computes as
-- kind='deadline_cdf' (core/deadline-cdf.js + computeDeadlineCdfRecord) instead of categorical /
-- survival. Additive: only WIDENS the allowed set (the 0007 list + 'deadline_cdf'); every existing
-- row stays valid. Apply by hand to DEV, then PROD at merge time.
-- Verify after apply:
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'markets_kind_check';
--   → lists 'deadline_cdf'.

alter table public.markets drop constraint if exists markets_kind_check;
alter table public.markets
  add constraint markets_kind_check
  check (kind in ('threshold_ladder', 'binary', 'directional_touch', 'categorical', 'deadline_cdf'));
