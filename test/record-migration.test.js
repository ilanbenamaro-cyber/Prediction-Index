// test/record-migration.test.js — static guards for migration 0021 (signal_scores).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();

test('0021 creates signal_scores with the contract columns and checks', () => {
  const up = sql('supabase/migrations/0021_signal_scores.sql');
  assert.match(up, /create table public\.signal_scores/);
  assert.match(up, /id bigserial primary key/);
  assert.match(up, /kind text not null check \(kind in \('edge', ?'calibration'\)\)/);
  assert.match(up, /basis text not null check \(basis in \('qualified', ?'anchor'\)\)/);
  assert.match(up, /status text not null check \(status in \('scored', ?'void', ?'excluded'\)\)/);
  assert.match(up, /legs jsonb not null/);
  assert.match(up, /resolution_sha256 text not null/);
  assert.match(up, /supersedes bigint,/);
  assert.match(up, /constraint signal_scores_key_ident unique \(id, kind, signal_id, basis\)/);
  assert.match(up, /foreign key \(supersedes, kind, signal_id, basis\) references public\.signal_scores \(id, kind, signal_id, basis\)/);
  for (const c of ['shares', 'cost', 'fees', 'paid', 'pnl', 'ret']) assert.match(up, new RegExp(`${c} numeric[,)]`), c);
  assert.match(up, /scored_at timestamptz not null default now\(\)/);
});

test('0021 insert-once indexes: partial unique on (kind, signal_id, basis) and unique supersedes', () => {
  const up = sql('supabase/migrations/0021_signal_scores.sql');
  assert.match(up, /create unique index [a-z_]+ on public\.signal_scores \(kind, signal_id, basis\) where supersedes is null;/);
  assert.match(up, /create unique index [a-z_]+ on public\.signal_scores \(supersedes\) where supersedes is not null;|create unique index [a-z_]+ on public\.signal_scores \(supersedes\);/);
});

test('0021 deny-all RLS, revokes mutation from every API role, grants only select/insert + sequence', () => {
  const up = sql('supabase/migrations/0021_signal_scores.sql');
  assert.match(up, /alter table public\.signal_scores enable row level security;/);
  assert.doesNotMatch(up, /create policy/);
  assert.match(up, /revoke all on public\.signal_scores from anon, authenticated;/);
  assert.match(up, /revoke all on sequence public\.signal_scores_id_seq from anon, authenticated;/);
  assert.match(up, /revoke update, delete, truncate on public\.signal_scores from public, anon, authenticated, service_role;/);
  assert.match(up, /grant select, insert on public\.signal_scores to service_role;/);
  assert.match(up, /grant usage, select on sequence public\.signal_scores_id_seq to service_role;/);
  assert.match(up, /notify pgrst, 'reload schema';/);
  assert.doesNotMatch(up, /grant[^;]*(update|delete|truncate)/);
});

test('0021 down drops the table', () => {
  const down = sql('supabase/migrations/0021_signal_scores_down.sql');
  assert.match(down, /drop table if exists public\.signal_scores/);
  assert.match(down, /notify pgrst, 'reload schema';/);
});
