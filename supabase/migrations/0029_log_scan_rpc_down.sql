-- 0029_log_scan_rpc_down.sql — reverse 0029: drop public.log_scan.
-- Safe with the PR 2.2 code deployed: writeScan sees PGRST202 / 42883, logs SCAN RPC MISSING and uses the JS writer.

drop function if exists public.log_scan(text, jsonb, jsonb);

notify pgrst, 'reload schema';

delete from public.schema_migrations where version = '0029';
