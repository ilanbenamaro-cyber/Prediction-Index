// test/universe-cal-migration.test.js — static guards for migration 0030 (scan_universe_cal, plan 2.3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXPECTED } from '../lib/verify-grants-checks.mjs';

const sql = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
    .replace(/--.*$/gm, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
const UP = sql('supabase/migrations/0030_scan_universe_cal.sql');
const DOWN = sql('supabase/migrations/0030_scan_universe_cal_down.sql');

test("0030: one row per universe (manifest) version + the pointer's manifest column, the columns the store writes, RLS on, no policies", () => {
  assert.match(
    UP,
    /create table if not exists public\.scan_universe_cal \( universe_version text primary key, version text not null, sha256 text not null, data text not null, written_at timestamptz not null default now\(\) \);/,
  );
  assert.match(UP, /alter table public\.scan_universe add column if not exists manifest jsonb;/);
  assert.match(UP, /alter table public\.scan_universe_cal enable row level security;/);
  assert.doesNotMatch(UP, /create policy/);
});

test('0030: client roles revoked, explicit service_role grants, none to clients; verify-grants expects none; reloads', () => {
  assert.match(UP, /revoke all on public\.scan_universe_cal from public, anon, authenticated;/);
  assert.match(UP, /grant select, insert, update, delete on public\.scan_universe_cal to service_role;/);
  assert.doesNotMatch(UP, /grant [^;]* to [^;]*\b(anon|authenticated|public)\b/);
  assert.deepEqual(EXPECTED.scan_universe_cal, {});
  assert.match(
    UP,
    /notify pgrst, 'reload schema'; insert into public\.schema_migrations \(version, name, checksum\) values \('0030', '0030_scan_universe_cal', '[0-9a-f]{64}'\) on conflict \(version\) do nothing;\s*$/,
  );
});

test('0030 down: drops the new table and column, reloads, removes its ledger row', () => {
  assert.equal(
    DOWN.trim(),
    "drop table if exists public.scan_universe_cal; alter table public.scan_universe drop column if exists manifest; notify pgrst, 'reload schema'; delete from public.schema_migrations where version = '0030';",
  );
});
