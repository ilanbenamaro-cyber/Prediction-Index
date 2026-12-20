// test/event-indexes-migration.test.js — static guards for migration 0023 (event-log indexes, list views, counts RPC).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();
const UP = 'supabase/migrations/0023_event_indexes.sql';
const DOWN = 'supabase/migrations/0023_event_indexes_down.sql';

test('0023 creates the partial opened-at and (kind, seq) indexes on both event logs, non-concurrently', () => {
  const up = sql(UP);
  for (const t of ['edge_events', 'calibration_events']) {
    assert.match(up, new RegExp(`create index if not exists ${t}_opened_at_idx on public\\.${t} \\(at\\) where kind = 'opened';`), t);
    assert.match(up, new RegExp(`create index if not exists ${t}_kind_seq_idx on public\\.${t} \\(kind, seq\\);`), t);
  }
  assert.doesNotMatch(up, /concurrently/); // the SQL editor runs in a transaction
});

test('0023 list views: security_invoker, no booksUsed, never the logged_* baselines, service_role only', () => {
  const up = sql(UP);
  assert.match(up, /create or replace view public\.edges_list with \(security_invoker = on\) as/);
  assert.match(up, /create or replace view public\.calibration_list with \(security_invoker = on\) as/);
  assert.match(up, /c\.edge - 'booksused' as edge,/);
  assert.match(up, /c\.signal - 'booksused' as signal,/);
  assert.match(up, / as leg_asks,/);
  assert.doesNotMatch(up, /logged_edge|logged_signal/);
  for (const v of ['edges_list', 'calibration_list']) {
    assert.match(up, new RegExp(`revoke all on public\\.${v} from public, anon, authenticated;`), v);
    assert.match(up, new RegExp(`grant select on public\\.${v} to service_role;`), v);
  }
  assert.doesNotMatch(up, /grant[^;]*to (public|anon|authenticated)/);
});

test('0023 calibration_counts(): one row, sql stable, security invoker, empty search_path, service_role only', () => {
  const up = sql(UP);
  assert.match(
    up,
    /create or replace function public\.calibration_counts\(\) returns table \(samples bigint, markets_with_samples bigint\) language sql stable security invoker set search_path = ''/,
  );
  assert.match(up, /count\(\*\) from public\.calibration_samples\)/);
  assert.match(up, /count\(\*\) from public\.calibration_markets m where m\.n_samples > 0\)/);
  assert.match(up, /revoke execute on function public\.calibration_counts\(\) from public, anon, authenticated;/);
  assert.match(up, /grant execute on function public\.calibration_counts\(\) to service_role;/);
  assert.match(up, /notify pgrst, 'reload schema';/);
});

test('0023 count filters match the JS counts it replaces (lib/calibration-store.mjs)', () => {
  const js = read('lib/calibration-store.mjs');
  assert.match(js, /countSamples = \(client = db\(\)\) => exactCount\(client, 'calibration_samples'\);/);
  assert.match(js, /countMarketsWithSamples = \(client = db\(\)\) => exactCount\(client, 'calibration_markets', \(q\) => q\.gt\('n_samples', 0\)\);/);
});

test('0023 down drops every object it created', () => {
  const down = sql(DOWN);
  assert.match(down, /drop function if exists public\.calibration_counts\(\);/);
  assert.match(down, /drop view if exists public\.calibration_list;/);
  assert.match(down, /drop view if exists public\.edges_list;/);
  for (const i of ['edge_events_opened_at_idx', 'calibration_events_opened_at_idx', 'edge_events_kind_seq_idx', 'calibration_events_kind_seq_idx']) {
    assert.match(down, new RegExp(`drop index if exists public\\.${i};`), i);
  }
  assert.match(down, /notify pgrst, 'reload schema';/);
});
