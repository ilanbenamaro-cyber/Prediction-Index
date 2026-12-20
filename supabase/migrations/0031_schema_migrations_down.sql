-- 0031_schema_migrations_down.sql — reverse 0031: drop the migration ledger. Nothing reads it but scripts/gates/verify-migrations.mjs
-- (which then answers NOT RUN with the recipe). Future migrations' ledger lines fail without it, so re-apply 0031 first.

drop table if exists public.schema_migrations;

notify pgrst, 'reload schema';
