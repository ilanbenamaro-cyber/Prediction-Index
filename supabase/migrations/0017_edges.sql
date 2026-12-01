-- 0017_edges.sql — edge screener storage (Phase 1): current edges, append-only event log,
-- the universe the cron scans, and the phase-3 scoring anchor.
--
-- RLS MODEL — mirrors market_history (0006) / cron_runs (0015): RLS enabled, NO policies =
-- deny-all to anon/authenticated. The ONLY reader/writer is the SERVICE ROLE, from server-only
-- modules (lib/edges-store.mjs). Edge data is not per-tenant, so no firewall filter is needed.
-- service_role bypasses RLS but still needs table/sequence GRANTs (CONTEXT.md gotcha 1), so they
-- are explicit below. Reversible via 0017_edges_down.sql.

create table if not exists public.edges_current (
  id            text primary key,
  edge          jsonb not null,   -- latest scan (display)
  logged_edge   jsonb not null,   -- edge as of the last opened/resized event: the resize baseline
  first_seen_at timestamptz not null,
  updated_at    timestamptz not null
);

-- Append-only: nothing but service_role ever gets a grant, and service_role gets no update/delete.
create table if not exists public.edge_events (
  seq          bigserial primary key,
  edge_id      text not null,
  kind         text not null check (kind in ('opened','resized','closed')),
  at           timestamptz not null default now(),
  edge         jsonb not null,
  books        jsonb,
  books_sha256 text
);
create index if not exists edge_events_edge_id_idx on public.edge_events (edge_id, seq);

-- One row, replaced by each complete universe refresh.
create table if not exists public.scan_universe (
  id           int primary key check (id = 1),
  structures   jsonb not null,   -- Structure[]
  fees         jsonb not null,   -- { [tokenId]: { feesEnabled, feeSchedule } }
  events       int not null,
  refreshed_at timestamptz not null
);

-- Phase-3 scoring anchor: insert-once per edge.
create table if not exists public.edge_anchors (
  edge_id        text primary key,
  opened_seq     bigint not null references public.edge_events(seq),
  per_share_cost numeric not null,
  shares         numeric not null
);

alter table public.edges_current enable row level security;
alter table public.edge_events   enable row level security;
alter table public.scan_universe enable row level security;
alter table public.edge_anchors  enable row level security;

grant select, insert, update, delete on public.edges_current to service_role;
grant select, insert                 on public.edge_events   to service_role;  -- append-only
grant select, insert, update, delete on public.scan_universe to service_role;
grant select, insert                 on public.edge_anchors  to service_role;  -- insert-once
grant usage, select on sequence public.edge_events_seq_seq to service_role;

notify pgrst, 'reload schema';
