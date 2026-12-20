// test/grants-migration.test.js — static guards for migration 0025 (client-role privileges) and its consumers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { EXPECTED } from '../lib/verify-grants-checks.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();
const UP = 'supabase/migrations/0025_harden_grants.sql';
const DOWN = 'supabase/migrations/0025_harden_grants_down.sql';
const list = (s) => s.split(',').map((x) => x.trim().replace(/^public\./, ''));

/** Relations created by the up migrations (tables and views in public). */
function createdRelations() {
  const out = new Set();
  for (const f of readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql') && !f.endsWith('_down.sql'))) {
    for (const m of sql(`supabase/migrations/${f}`).matchAll(/create (?:or replace )?(?:table|view) (?:if not exists )?public\.([a-z0-9_]+)/g)) out.add(m[1]);
  }
  return out;
}

test('EXPECTED in verify-grants covers exactly the relations the migrations create', () => {
  assert.deepEqual([...createdRelations()].sort(), Object.keys(EXPECTED).sort());
});

test('0025 profiles: table update revoked, display_name column update granted, 80-char check', () => {
  const up = sql(UP);
  assert.match(up, /revoke update on public\.profiles from authenticated;/);
  assert.match(up, /grant update \(display_name\) on public\.profiles to authenticated;/);
  assert.match(up, /alter table public\.profiles add constraint display_name_len check \(char_length\(display_name\) <= 80\);/);
  assert.doesNotMatch(up, /grant update on public\.profiles/);
});

test('0025 revokes all client-role privileges on every relation, then grants authenticated exactly EXPECTED', () => {
  const up = sql(UP);
  const revokedFrom = { anon: new Set(), authenticated: new Set() };
  // Revokes may live in 0025 or in a later migration that creates a new relation (e.g. the 0023 views).
  const allUp = readdirSync(new URL('../supabase/migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql') && !f.endsWith('_down.sql') && f >= '0023').sort()
    .map((f) => sql(`supabase/migrations/${f}`)).join('\n');
  for (const m of allUp.matchAll(/revoke all on ((?:public\.[a-z0-9_]+(?:, )?)+) from ([a-z, ]+);/g)) {
    const roles = m[2].split(',').map((r) => r.trim());
    for (const t of list(m[1])) for (const r of roles) if (revokedFrom[r]) revokedFrom[r].add(t);
  }
  for (const t of Object.keys(EXPECTED)) {
    assert.ok(revokedFrom.anon.has(t), `anon revoke on ${t}`);
    assert.ok(revokedFrom.authenticated.has(t), `authenticated revoke on ${t}`);
  }
  // grants live in 0025, or in the later migration that creates the relation (0033 alerts); column lists expand
  // (`update (a, b)` = UPDATE(a), UPDATE(b))
  const grantSrc = [up, ...readdirSync(new URL('../supabase/migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql') && !f.endsWith('_down.sql') && f > '0025').sort()
    .map((f) => sql(`supabase/migrations/${f}`))].join('\n');
  const granted = {};
  for (const m of grantSrc.matchAll(/grant ([a-z, ()_]+?) on public\.([a-z0-9_]+) to authenticated;/g)) {
    const privs = [];
    for (const g of m[1].matchAll(/(\w+)(?: \(([\w, ]+)\))?/g)) {
      if (g[2]) for (const c of g[2].split(',')) privs.push(`${g[1].toUpperCase()}(${c.trim()})`);
      else privs.push(g[1].toUpperCase());
    }
    (granted[m[2]] ??= new Set());
    for (const p of privs) granted[m[2]].add(p);
  }
  for (const [t, byRole] of Object.entries(EXPECTED)) {
    assert.deepEqual([...(granted[t] ?? [])].sort(), [...(byRole.authenticated ?? [])].sort(), t);
  }
  assert.doesNotMatch(grantSrc, /grant [^;]* to [^;]*\banon\b/);
  assert.doesNotMatch(grantSrc, /grant [^;]* on public\.[a-z0-9_]+ to [^;]*\bpublic\b/);
});

test('0025 membership helpers: execute revoked from public/anon, re-granted to authenticated', () => {
  const up = sql(UP);
  assert.match(up, /revoke execute on function public\.is_org_member\(uuid\), public\.shares_org\(uuid\) from public, anon;/);
  assert.match(up, /grant execute on function public\.is_org_member\(uuid\), public\.shares_org\(uuid\) to authenticated;/);
});

test('0025 definer functions pin search_path to empty and strip default execute', () => {
  const up = sql(UP);
  const defs = [...up.matchAll(/create (?:or replace )?function public\.([a-z_]+)\(([^)]*)\)(.*?)as \$\$/g)];
  assert.deepEqual(defs.map((d) => d[1]).sort(), ['grants_report', 'pending_member_emails']);
  for (const [, name, , head] of defs) {
    assert.match(head, /security definer set search_path = ''/, name);
  }
  assert.match(up, /revoke execute on function public\.pending_member_emails\(uuid\) from public, anon, authenticated;/);
  assert.match(up, /grant execute on function public\.pending_member_emails\(uuid\) to authenticated;/);
  assert.match(up, /revoke execute on function public\.grants_report\(\) from public, anon, authenticated;/);
  assert.match(up, /grant execute on function public\.grants_report\(\) to service_role;/);
  assert.doesNotMatch(up, /grant execute on function public\.grants_report\(\) to [^;]*(anon|authenticated)/);
});

test('0025 pending_member_emails: pending rows of the given org, gated by is_org_admin, reads auth.users', () => {
  const body = sql(UP).match(/create function public\.pending_member_emails.*?\$\$(.*?)\$\$/)[1];
  assert.match(body, /join auth\.users u on u\.id = m\.user_id/);
  assert.match(body, /m\.org_id = p_org/);
  assert.match(body, /m\.status = 'pending'/);
  assert.match(body, /public\.is_org_admin\(p_org\)/);
});

test('0025 grants_report: has_table_privilege for the four table privileges, both client roles, every public relation', () => {
  const body = sql(UP).match(/create function public\.grants_report.*?\$\$(.*?)\$\$/)[1];
  assert.match(body, /pg_catalog\.has_table_privilege\(cr\.rolname::name, r\.oid, tp\.priv\)/);
  for (const p of ['select', 'insert', 'update', 'delete']) assert.match(body, new RegExp(`'${p}'::text`));
  assert.match(body, /\('anon'::text\), \('authenticated'::text\)/);
  assert.match(body, /n\.nspname = 'public'/);
  assert.match(body, /has_column_privilege/);
  assert.doesNotMatch(body, /\b(insert into|update public|delete from)\b/);
});

test('0025 records the prior ACLs before changing them, and ends with a schema reload', () => {
  const up = sql(UP);
  const snap = up.indexOf('insert into migration_state.acl_baseline_0025');
  assert.ok(snap > 0, 'baseline insert present');
  assert.ok(snap < up.indexOf('revoke update on public.profiles'), 'baseline taken before the first revoke');
  assert.match(up, /revoke all on migration_state\.acl_baseline_0025 from public, anon, authenticated;/);
  assert.match(up.trim(), /notify pgrst, 'reload schema';$/);
});

test('0025 down restores from the baseline and removes what 0025 added', () => {
  const down = sql(DOWN);
  assert.match(down, /from migration_state\.acl_baseline_0025/);
  assert.match(down, /aclexplode/);
  assert.match(down, /revoke all on public\.%i from anon, authenticated/);
  assert.match(down, /drop function if exists public\.grants_report\(\);/);
  assert.match(down, /drop function if exists public\.pending_member_emails\(uuid\);/);
  assert.match(down, /alter table public\.profiles drop constraint if exists display_name_len;/);
  assert.match(down, /drop table migration_state\.acl_baseline_0025;/);
  assert.match(down.trim(), /notify pgrst, 'reload schema';$/);
});

test('PendingMembers shows the email from pending_member_emails, not profiles.email', () => {
  const src = read('components/zones/PendingMembers.tsx');
  assert.match(src, /rpc\('pending_member_emails', \{ p_org: orgId \}\)/);
  assert.doesNotMatch(src, /select\('[^']*\bemail\b[^']*'\)/);
});

test('verify-grants: one read-only rpc, no table access, D19 exit 2 recipe names 0025', () => {
  const src = read('scripts/gates/verify-grants.mjs');
  assert.match(src, /\.rpc\('grants_report'\)/);
  assert.equal((src.match(/\.rpc\(/g) ?? []).length, 1);
  assert.doesNotMatch(src, /\.from\(/);
  assert.match(src, /process\.exit\(2\)/);
  assert.match(src, /0025_harden_grants\.sql/);
});
