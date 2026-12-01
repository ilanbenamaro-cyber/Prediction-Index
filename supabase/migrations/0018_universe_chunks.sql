-- 0018_universe_chunks.sql — compact, chunked universe storage (edge screener, Task 6b).
--
-- WHY: the universe as one jsonb row was ~39 MB (structures + per-token fees) and Supabase answered
-- 520 on write; reading it every minute would also be ~56 GB/day. It is now gzip+base64, split into
-- <= 900k-char chunks keyed by content version (lib/universe-codec.mjs). scan_universe (id = 1) stays a
-- single row but becomes a POINTER to the live version; the legacy structures/fees columns are kept
-- (nullable) so this migration is additive and 0017 data is not destroyed.
--
-- RLS MODEL — identical to 0017: RLS enabled, NO policies = deny-all to anon/authenticated; only the
-- SERVICE ROLE (lib/edges-store.mjs) reads/writes. service_role still needs explicit GRANTs
-- (CONTEXT.md gotcha 1). Reversible via 0018_universe_chunks_down.sql.

create table if not exists public.scan_universe_chunks (
  version text not null,
  idx     int  not null,
  data    text not null,
  primary key (version, idx)
);

alter table public.scan_universe
  add column if not exists version     text,
  add column if not exists sha256      text,
  add column if not exists chunk_count int,
  add column if not exists gz_bytes    int;

alter table public.scan_universe alter column structures drop not null;
alter table public.scan_universe alter column fees       drop not null;

alter table public.scan_universe_chunks enable row level security;

grant select, insert, update, delete on public.scan_universe_chunks to service_role;

notify pgrst, 'reload schema';
