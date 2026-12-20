// test/record-display-migration.test.js — static guards for migration 0024 (signal_score_display + record_counts()).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXPECTED } from '../lib/verify-grants-checks.mjs';
import { CAL_COUNTED_FIELDS, EDGE_COUNTED_FIELDS } from '../lib/record-store.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();
const UP = 'supabase/migrations/0024_signal_score_display.sql';
const DOWN = 'supabase/migrations/0024_signal_score_display_down.sql';

test('0024 table: score_id is the PK and a FK to signal_scores(id), display jsonb not null, built_at default now()', () => {
  const up = sql(UP);
  assert.match(
    up,
    /create table public\.signal_score_display \( score_id bigint primary key references public\.signal_scores \(id\), display jsonb not null, built_at timestamptz not null default now\(\) \);/,
  );
  assert.doesNotMatch(up, /alter table public\.signal_scores\b/); // the write-once trust table is not altered (R10)
  assert.doesNotMatch(up, /bigserial|create sequence/); // the PK is a FK: no sequence to grant
});

test('0024 insert-once: deny-all RLS, no policy, update/delete/truncate revoked from every API role, select+insert only', () => {
  const up = sql(UP);
  assert.match(up, /alter table public\.signal_score_display enable row level security;/);
  assert.doesNotMatch(up, /create policy/);
  assert.match(up, /revoke all on public\.signal_score_display from public, anon, authenticated;/);
  assert.match(up, /revoke update, delete, truncate on public\.signal_score_display from public, anon, authenticated, service_role;/);
  assert.match(up, /grant select, insert on public\.signal_score_display to service_role;/);
  assert.doesNotMatch(up, /grant[^;]*(update|delete|truncate)/);
  assert.doesNotMatch(up, /grant[^;]*to [^;]*\b(public|anon|authenticated)\b/);
  // the grant follows the revoke (an earlier grant would be stripped by it)
  assert.ok(up.indexOf('grant select, insert on public.signal_score_display') > up.indexOf('revoke update, delete, truncate on public.signal_score_display'));
});

test('0024 record_counts(): sql stable, security invoker, empty search_path, service_role execute only', () => {
  const up = sql(UP);
  assert.match(
    up,
    /create or replace function public\.record_counts\(\) returns table \(edge_open bigint, calibration_open bigint, not_counted_logged bigint, missing_display bigint, counted_anchor_keys text\[\]\) language sql stable security invoker set search_path = ''/,
  );
  assert.doesNotMatch(up, /security definer/);
  assert.match(up, /revoke execute on function public\.record_counts\(\) from public, anon, authenticated;/);
  assert.match(up, /grant execute on function public\.record_counts\(\) to service_role;/);
  assert.doesNotMatch(up, /\b(insert into|update public|delete from)\b/); // read-only body
  assert.match(up, /notify pgrst, 'reload schema';/);
});

test('0024 counted rule mirrors core/record/value.js isCounted (same fields, $1, float8, opened/resized only)', () => {
  const up = sql(UP);
  const value = read('core/record/value.js');
  assert.match(value, /export const DUST_USD = 1;/);
  assert.match(value, /payload\.tradable === true && valueUsdOf\(payload\) >= DUST_USD/);
  assert.match(value, /payload\.kind === 'calibration' \? payload\.evpershare \* payload\.shares : payload\.net/i);
  assert.match(up, /jsonb_to_record\(e\.edge\) as x\(tradable jsonb, net jsonb\)/);
  assert.match(up, /x\.tradable = 'true'::jsonb and jsonb_typeof\(x\.net\) = 'number' then x\.net::float8 >= 1/);
  assert.match(up, /jsonb_to_record\(c\.signal\) as x\(tradable jsonb, kind jsonb, "evpershare" jsonb, shares jsonb\)/);
  assert.match(up, /x\.kind = '"calibration"'::jsonb/);
  assert.match(up, /x\."evpershare"::float8 \* x\.shares::float8 >= 1/);
  assert.equal((up.match(/kind in \('opened', 'resized'\)/g) ?? []).length, 2);
  // the gate's light read selects exactly these fields, so the JS twin sees what the SQL reads
  assert.deepEqual(EDGE_COUNTED_FIELDS, ['tradable', 'net']);
  assert.deepEqual(CAL_COUNTED_FIELDS, ['kind', 'tradable', 'evPerShare', 'shares']);
});

test('0024 is in verify-grants EXPECTED with no client privileges', () => {
  assert.deepEqual(EXPECTED.signal_score_display, {});
});

test('0024 down drops the RPC and the table', () => {
  const down = sql(DOWN);
  assert.match(down, /drop function if exists public\.record_counts\(\);/);
  assert.match(down, /drop table if exists public\.signal_score_display;/);
  assert.match(down, /notify pgrst, 'reload schema';/);
});
