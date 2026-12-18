-- 0025_harden_grants_down.sql — reverse 0025_harden_grants.sql.
--
-- Restores, for the client roles (anon, authenticated), the exact relation, column and function ACLs
-- recorded in migration_state.acl_baseline_0025 when 0025 was applied on THIS project (dev and prod
-- had different pre-0025 privileges, so a hard-coded list could not be exact for both). Then drops
-- the 0025 functions, the display_name constraint and the baseline table.
-- Apply as ONE unit in the SQL editor.

do $$
declare
  r record;
begin
  if to_regclass('migration_state.acl_baseline_0025') is null then
    raise exception '0025 down: migration_state.acl_baseline_0025 not found; nothing to restore from';
  end if;

  -- relations: clear the client roles (also clears their column privileges), then re-grant the baseline
  for r in
    select b.name
      from migration_state.acl_baseline_0025 b
     where b.kind = 'relation' and to_regclass(format('public.%I', b.name)) is not null
  loop
    execute format('revoke all on public.%I from anon, authenticated', r.name);
  end loop;

  for r in
    select b.kind, b.name, b.attname, x.privilege_type, x.is_grantable, g.rolname
      from migration_state.acl_baseline_0025 b
      cross join lateral pg_catalog.aclexplode(b.acl) x
      join pg_catalog.pg_roles g on g.oid = x.grantee
     where b.kind in ('relation', 'column') and b.acl is not null
       and g.rolname in ('anon', 'authenticated')
       and to_regclass(format('public.%I', b.name)) is not null
  loop
    if r.kind = 'relation' then
      execute format('grant %s on public.%I to %I%s', r.privilege_type, r.name, r.rolname,
                     case when r.is_grantable then ' with grant option' else '' end);
    else
      execute format('grant %s (%I) on public.%I to %I%s', r.privilege_type, r.attname, r.name, r.rolname,
                     case when r.is_grantable then ' with grant option' else '' end);
    end if;
  end loop;

  -- functions: clear public/anon/authenticated, then re-grant the baseline (null acl = default: PUBLIC execute)
  for r in
    select b.name, b.acl from migration_state.acl_baseline_0025 b where b.kind = 'function'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.name);
    if r.acl is null then
      execute format('grant execute on function %s to public', r.name);
    end if;
  end loop;

  for r in
    select b.name, x.grantee, x.is_grantable, g.rolname
      from migration_state.acl_baseline_0025 b
      cross join lateral pg_catalog.aclexplode(b.acl) x
      left join pg_catalog.pg_roles g on g.oid = x.grantee
     where b.kind = 'function' and b.acl is not null and x.privilege_type = 'EXECUTE'
       and (x.grantee = 0 or g.rolname in ('anon', 'authenticated'))
  loop
    if r.grantee = 0 then
      execute format('grant execute on function %s to public', r.name);
    else
      execute format('grant execute on function %s to %I%s', r.name, r.rolname,
                     case when r.is_grantable then ' with grant option' else '' end);
    end if;
  end loop;
end;
$$;

drop function if exists public.grants_report();
drop function if exists public.pending_member_emails(uuid);

alter table public.profiles drop constraint if exists display_name_len;

drop table migration_state.acl_baseline_0025;
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'migration_state'
    union all
    select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'migration_state'
  ) then
    drop schema if exists migration_state;
  end if;
end;
$$;

notify pgrst, 'reload schema';
