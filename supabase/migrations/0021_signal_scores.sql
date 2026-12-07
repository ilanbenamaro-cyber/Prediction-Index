-- 0021_signal_scores.sql — insert-once score record for published edge / calibration signals.
--
-- One row per (kind, signal_id, basis) while supersedes is null; a correction is a NEW row whose
-- supersedes points at the row it replaces (at most one correction per row). Rows are never updated
-- or deleted. Money columns are nullable: an exclusion written before resolution has null money
-- fields and legs = '[]'.
-- status: scored | void | excluded. basis: qualified | anchor.
-- Reversible via 0021_signal_scores_down.sql.

create table public.signal_scores (
  id                bigserial primary key,
  kind              text not null check (kind in ('edge', 'calibration')),
  signal_id         text not null,
  basis             text not null check (basis in ('qualified', 'anchor')),
  event_seq         bigint not null,
  status            text not null check (status in ('scored', 'void', 'excluded')),
  reason            text,
  legs              jsonb not null,
  resolution_sha256 text not null,
  shares            numeric,
  cost              numeric,
  fees              numeric,
  paid              numeric,
  pnl               numeric,
  ret               numeric,
  promised_met      boolean,
  won               boolean,
  scored_at         timestamptz not null default now(),
  supersedes        bigint,
  constraint signal_scores_key_ident unique (id, kind, signal_id, basis),
  -- a correction must share its parent's identity (null supersedes skips the check, MATCH SIMPLE)
  constraint signal_scores_supersedes_same_key foreign key (supersedes, kind, signal_id, basis)
    references public.signal_scores (id, kind, signal_id, basis)
);

create unique index signal_scores_one_original on public.signal_scores (kind, signal_id, basis) where supersedes is null;
create unique index signal_scores_one_correction on public.signal_scores (supersedes) where supersedes is not null;

-- Deny-all RLS: enabled, no policies. service_role bypasses RLS, so grants below are the real gate.
alter table public.signal_scores enable row level security;

-- New tables do not reliably grant service_role; be explicit, and strip every mutating privilege.
revoke all on public.signal_scores from anon, authenticated;
revoke all on sequence public.signal_scores_id_seq from anon, authenticated;
revoke update, delete, truncate on public.signal_scores from public, anon, authenticated, service_role;
grant select, insert on public.signal_scores to service_role;
grant usage, select on sequence public.signal_scores_id_seq to service_role;

notify pgrst, 'reload schema';
