-- 0026_cron_heartbeat_lease_down.sql — reverse 0026: drop the lease RPCs and the heartbeat/lease tables.
-- The cron routes keep running without them (they log loudly and run with no lease); /api/health answers 503
-- not_configured until 0026 is re-applied.

drop function if exists public.release_lease(text, uuid);
drop function if exists public.acquire_lease(text, uuid, int);
drop table if exists public.cron_lease;
drop table if exists public.cron_heartbeat;

notify pgrst, 'reload schema';
