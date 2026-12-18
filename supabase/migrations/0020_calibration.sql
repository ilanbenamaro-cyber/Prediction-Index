-- 0020_calibration.sql — calibration (Edge Screener phase 2): resolved-history samples + processed-market ledger,
-- versioned bins, and the live signal log (current set, append-only events, insert-once phase-3 anchors).
-- Design: notes/2026-12-calibration-design-active.md §5.
--
-- RLS MODEL — identical to 0017/0018: RLS enabled, NO policies = deny-all to anon/authenticated. The ONLY
-- reader/writer is the SERVICE ROLE from server-only modules (lib/calibration-store.mjs, lib/calibration-read.mjs).
-- service_role bypasses RLS but still needs explicit table/sequence GRANTs (CONTEXT.md gotcha 1).
-- calibration_events / calibration_anchors are append-only / insert-once by REVOKE (the 0019 pattern).
-- Reversible via 0020_calibration_down.sql.

-- Processed ledger: one row per eligible market whose history was fetched, including those with no sample.
create table if not exists public.calibration_markets (
  market_id        text primary key,
  event_id         text,
  tags             jsonb not null default '[]'::jsonb,  -- event tag labels, so a mapping change can recategorize
  category         text not null,
  closed_at        timestamptz not null,
  n_samples        int not null,
  no_sample_reason text,
  series_sha256    text,
  processed_at     timestamptz not null default now()
);

create table if not exists public.calibration_samples (
  market_id      text not null,
  horizon        text not null check (horizon in ('H1','H2','H3')),
  event_id       text,
  category       text not null,
  band           int not null check (band between 0 and 11),
  price          numeric not null check (price >= 0 and price <= 1),
  price_t        bigint not null,
  outcome        int not null check (outcome in (0,1)),
  closed_at      timestamptz not null,
  end_date       timestamptz not null,
  anchor_date    date not null,
  split          text not null check (split in ('train','test')),
  volume         numeric not null,
  series_sha256  text not null,
  series_first_t bigint,
  series_last_t  bigint,
  sampled_at     timestamptz not null default now(),
  primary key (market_id, horizon)
);

create table if not exists public.calibration_bins (
  version      text primary key,
  built_at     timestamptz not null,
  sample_count int not null,
  market_count int not null,
  watermark    timestamptz,   -- event closedTime up to which history is complete
  config       jsonb not null,
  bins         jsonb not null
);
create index if not exists calibration_bins_built_at_idx on public.calibration_bins (built_at desc);

create table if not exists public.calibration_current (
  id             text primary key,
  signal         jsonb not null,   -- latest scan (display)
  logged_signal  jsonb not null,   -- signal as of the last opened/resized event: the resize baseline
  first_seen_at  timestamptz not null,
  updated_at     timestamptz not null
);

create table if not exists public.calibration_events (
  seq          bigserial primary key,
  signal_id    text not null,
  kind         text not null check (kind in ('opened','resized','closed')),
  reason       text,             -- closed only: bin_not_live | no_longer_qualifies
  at           timestamptz not null default now(),
  signal       jsonb not null,
  books        jsonb,
  books_sha256 text
);
create index if not exists calibration_events_signal_id_idx on public.calibration_events (signal_id, seq);

-- Phase-3 scoring anchor: insert-once per signal, at its FIRST opened event and the bins it was published under.
create table if not exists public.calibration_anchors (
  signal_id      text primary key,
  opened_seq     bigint not null references public.calibration_events(seq),
  per_share_cost numeric not null,
  shares         numeric not null,
  bins_version   text not null
);

alter table public.calibration_markets enable row level security;
alter table public.calibration_samples enable row level security;
alter table public.calibration_bins    enable row level security;
alter table public.calibration_current enable row level security;
alter table public.calibration_events  enable row level security;
alter table public.calibration_anchors enable row level security;

grant select, insert, update, delete on public.calibration_markets to service_role;
grant select, insert, update, delete on public.calibration_samples to service_role;
grant select, insert, update, delete on public.calibration_bins    to service_role;
grant select, insert, update, delete on public.calibration_current to service_role;
grant usage, select on sequence public.calibration_events_seq_seq to service_role;

-- Append-only / insert-once: default privileges may hand update/delete/truncate to API roles; revoke explicitly.
revoke update, delete, truncate on public.calibration_events, public.calibration_anchors from anon, authenticated, service_role;
grant select, insert on public.calibration_events  to service_role;  -- append-only
grant select, insert on public.calibration_anchors to service_role;  -- insert-once

-- Bin aggregates in SQL (<= 432 rows) so no caller pages 0.5M samples to rebuild bins. Integer price sums keep
-- the bins version reproducible between Postgres and JS (core/calibration/bins.js aggregateSamples is the twin).
create or replace function public.calibration_aggregates()
returns table (category text, band int, horizon text, split text, n bigint, k bigint, sum_price_micros bigint)
language sql stable security invoker set search_path = public
as $$
  select s.category, s.band, s.horizon, s.split,
         count(*)::bigint, sum(s.outcome)::bigint, sum(round(s.price * 1000000))::bigint
  from public.calibration_samples s
  group by s.category, s.band, s.horizon, s.split
$$;
revoke execute on function public.calibration_aggregates() from public, anon, authenticated;
grant execute on function public.calibration_aggregates() to service_role;

notify pgrst, 'reload schema';
