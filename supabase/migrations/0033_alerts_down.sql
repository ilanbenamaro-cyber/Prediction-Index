-- 0033_alerts_down.sql — reverse 0033: drop the alert outbox and the alert rules (policies and grants go with them).
-- The code keeps running: the crons log "ALERTS OFF" and skip alert evaluation; /alerts says alerts are not set up
-- and the bell shows no count. Dropping the tables loses every user's rules and inbox for good: export them first if
-- they must be kept.

drop table if exists public.alert_outbox;
drop table if exists public.alert_rules;

notify pgrst, 'reload schema';

delete from public.schema_migrations where version = '0033';
