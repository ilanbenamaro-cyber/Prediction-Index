-- 0025_harden_grants.sql — tighten table and function privileges for the client roles.
--
-- Client roles (anon, authenticated) end up holding EXACTLY the privileges the app uses, on every
-- relation in public, on every project, whatever each project's default privileges handed out at
-- create time (dev and prod differ — gotcha 2). Everything else is service-role only.
--
--   anon           nothing on any relation in public.
--   authenticated  organizations       select
--                  profiles            select, update (display_name)
--                  org_membership      select, delete, update (status)      (as 0014)
--                  personal_watchlist  select, insert, delete
--                  org_watchlist       select, insert, delete
--                  my_visible_watchlist select
--                  org_join_codes      select                               (as 0012)
--                  all other relations nothing
--
-- Also: profiles.display_name gets the 80-char cap as a table constraint; a definer function lets an
-- org's active admins read the login email of that org's pending members; a service-role-only
-- report function exposes the effective client privileges to scripts/gates/verify-grants.mjs.
--
-- The previous ACLs of every touched relation and function are recorded first in
-- migration_state.acl_baseline_0025 so 0025_harden_grants_down.sql restores them exactly on each project.
--
-- Apply as ONE unit in the SQL editor (it runs in a single transaction). Requires 0001–0022.
-- Verify after apply on dev AND prod: node scripts/gates/verify-grants.mjs [--prod].
-- Reversible via 0025_harden_grants_down.sql.

-- ── 0. baseline of the current ACLs (read by the down migration) ──
-- (a schema PostgREST does not expose; no client role gets usage on it or privileges on the table)
create schema if not exists migration_state;

create table migration_state.acl_baseline_0025 (
  kind     text not null check (kind in ('relation', 'column', 'function')),
  name     text not null,   -- relation name in public, or regprocedure text for a function
  attname  text,            -- column name (kind = 'column' only)
  acl      aclitem[],       -- null = the built-in default ACL
  taken_at timestamptz not null default now()
);
alter table migration_state.acl_baseline_0025 enable row level security;
revoke all on migration_state.acl_baseline_0025 from public, anon, authenticated;

insert into migration_state.acl_baseline_0025 (kind, name, attname, acl)
  select 'relation', c.relname::text, null, c.relacl
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
  union all
  select 'column', c.relname::text, a.attname::text, a.attacl
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and a.attacl is not null
  union all
  select 'function', 'public.is_org_member(uuid)', null, p.proacl
    from pg_catalog.pg_proc p where p.oid = 'public.is_org_member(uuid)'::regprocedure
  union all
  select 'function', 'public.shares_org(uuid)', null, p.proacl
    from pg_catalog.pg_proc p where p.oid = 'public.shares_org(uuid)'::regprocedure;

-- ── 1. profiles: only display_name is client-writable, capped at 80 chars (as handle_new_user).
--       Section 3 re-asserts the complete authenticated set for profiles. ──
revoke update on public.profiles from authenticated;
grant update (display_name) on public.profiles to authenticated;
alter table public.profiles add constraint display_name_len check (char_length(display_name) <= 80);

-- ── 2. service-role-only relations: no client-role privileges ──
revoke all on public.markets, public.market_snapshots, public.market_history, public.cron_runs,
  public.allowed_emails, public.invite_codes from anon, authenticated;
revoke all on public.market_latest, public.edges_current, public.edge_events, public.scan_universe,
  public.edge_anchors, public.scan_universe_chunks, public.calibration_markets, public.calibration_samples,
  public.calibration_bins, public.calibration_current, public.calibration_events, public.calibration_anchors,
  public.signal_scores from anon, authenticated;

-- ── 3. user-data relations: nothing for anon; authenticated gets exactly the declared set ──
revoke all on public.organizations, public.profiles, public.org_membership, public.personal_watchlist,
  public.org_watchlist, public.market_latest, public.my_visible_watchlist from anon;
revoke all on public.org_join_codes from anon;

revoke all on public.organizations, public.profiles, public.org_membership, public.personal_watchlist,
  public.org_watchlist, public.my_visible_watchlist, public.org_join_codes from authenticated;
grant select                 on public.organizations        to authenticated;
grant select                 on public.profiles             to authenticated;
grant update (display_name)  on public.profiles             to authenticated;
grant select, delete         on public.org_membership       to authenticated;
grant update (status)        on public.org_membership       to authenticated;
grant select, insert, delete on public.personal_watchlist   to authenticated;
grant select, insert, delete on public.org_watchlist        to authenticated;
grant select                 on public.my_visible_watchlist to authenticated;
grant select                 on public.org_join_codes       to authenticated;

-- ── 4. membership helpers: execute for authenticated only (RLS policies call them as the querying
--       role, so the explicit grant is required once PUBLIC is revoked — see 0012) ──
revoke execute on function public.is_org_member(uuid), public.shares_org(uuid) from public, anon;
grant  execute on function public.is_org_member(uuid), public.shares_org(uuid) to authenticated;

-- ── 5. approval panel: login email of an org's PENDING members, for that org's ACTIVE admins only.
--       Any other caller gets zero rows. auth.users is read as the function owner. ──
create function public.pending_member_emails(p_org uuid)
  returns table (user_id uuid, email text)
  language sql stable
  security definer set search_path = ''
as $$
  select m.user_id, u.email::text
    from public.org_membership m
    join auth.users u on u.id = m.user_id
   where m.org_id = p_org
     and m.status = 'pending'
     and public.is_org_admin(p_org);
$$;

-- called from the admin's browser session (PendingMembers.tsx); the body self-guards via is_org_admin
revoke execute on function public.pending_member_emails(uuid) from public, anon, authenticated;
grant  execute on function public.pending_member_emails(uuid) to authenticated;

-- ── 6. effective client-role privileges on every relation in public (scripts/gates/verify-grants.mjs).
--       Table-level rows for select/insert/update/delete, plus one row per column privilege a role
--       holds without the table-level privilege, e.g. privilege = 'UPDATE(display_name)'. ──
create function public.grants_report()
  returns table (table_name text, role text, privilege text, granted boolean)
  language sql stable
  security definer set search_path = ''
as $$
  with rels as (
    select c.oid, c.relname::text as relname
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
  ),
  client_roles(rolname) as (values ('anon'::text), ('authenticated'::text)),
  table_privs(priv) as (values ('SELECT'::text), ('INSERT'::text), ('UPDATE'::text), ('DELETE'::text)),
  column_privs(priv) as (values ('SELECT'::text), ('INSERT'::text), ('UPDATE'::text))
  select r.relname, cr.rolname, tp.priv,
         pg_catalog.has_table_privilege(cr.rolname::name, r.oid, tp.priv)
    from rels r cross join client_roles cr cross join table_privs tp
  union all
  select r.relname, cr.rolname, cp.priv || '(' || a.attname::text || ')', true
    from rels r
    cross join client_roles cr
    cross join column_privs cp
    join pg_catalog.pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
   where not pg_catalog.has_table_privilege(cr.rolname::name, r.oid, cp.priv)
     and pg_catalog.has_column_privilege(cr.rolname::name, r.oid, a.attnum, cp.priv)
  order by 1, 2, 3;
$$;

revoke execute on function public.grants_report() from public, anon, authenticated;
grant  execute on function public.grants_report() to service_role;

notify pgrst, 'reload schema';
