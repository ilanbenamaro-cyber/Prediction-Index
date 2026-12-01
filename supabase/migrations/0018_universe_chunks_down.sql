-- 0018_universe_chunks_down.sql — reverse 0018_universe_chunks.sql.
-- Pointer-style rows have no structures/fees and cannot satisfy the restored NOT NULLs: delete them
-- (the next /api/universe run under the old code rewrites the row).
drop table if exists public.scan_universe_chunks;

delete from public.scan_universe where structures is null or fees is null;

alter table public.scan_universe
  drop column if exists version,
  drop column if exists sha256,
  drop column if exists chunk_count,
  drop column if exists gz_bytes;

alter table public.scan_universe alter column structures set not null;
alter table public.scan_universe alter column fees       set not null;

notify pgrst, 'reload schema';
