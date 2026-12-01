// test/edges-append-only-migration.test.js — static guards for migration 0019 and the schema gate's use of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();

test('0019 revokes update/delete/truncate on edge_events + edge_anchors from every API role; re-grants select, insert', () => {
  const up = sql('supabase/migrations/0019_edges_append_only.sql');
  assert.match(up, /revoke update, delete, truncate on public\.edge_events, public\.edge_anchors from anon, authenticated, service_role;/);
  assert.match(up, /grant select, insert on public\.edge_events to service_role;/);
  assert.match(up, /grant select, insert on public\.edge_anchors to service_role;/);
  assert.match(up, /notify pgrst, 'reload schema';/);
  assert.doesNotMatch(up, /grant[^;]*(update|delete|truncate)/);
});

test('0019 down restores 0017 grants and never re-grants update/delete/truncate', () => {
  const down = sql('supabase/migrations/0019_edges_append_only_down.sql');
  assert.match(down, /grant select, insert on public\.edge_events to service_role;/);
  assert.match(down, /grant select, insert on public\.edge_anchors to service_role;/);
  assert.match(down, /grant usage, select on sequence public\.edge_events_seq_seq to service_role;/);
  assert.doesNotMatch(down, /grant[^;]*(update|delete|truncate)/);
});

test('schema gate: dev delete-denied probe, "0019 not applied" exit 2, prod skips every write, recipe names 0019', () => {
  const src = read('scripts/verify-edges-schema.mjs');
  assert.match(src, /classifyDeleteProbe/);
  assert.match(src, /0019 not applied/);
  assert.match(src, /skipped on prod \(read-only\)/);
  assert.match(src, /for \(const t of PROD \? \[\] : \['edge_events', 'edge_anchors'\]\)/);
  // both clients go through the structural guard
  assert.match(src, /const sr = readOnlyGuard\(createClient\([^)]*\), PROD\)/);
  assert.match(src, /const anon = readOnlyGuard\(createClient\([^)]*\), PROD\)/);
  // no unguarded client: every createClient( call is wrapped
  assert.equal((src.match(/createClient\(url/g) ?? []).length, (src.match(/readOnlyGuard\(createClient\(url/g) ?? []).length);
  assert.match(src, /0019_edges_append_only\.sql/);
  assert.match(read('scripts/verify-edges.mjs'), /0019_edges_append_only\.sql/);
});

test('readOnlyGuard: on prod every mutating call and rpc throws before reaching the client; select passes', async () => {
  const { readOnlyGuard } = await import('../scripts/verify-edges-schema.mjs');
  const calls = [];
  const builder = (t) => {
    const b = {};
    for (const m of ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'limit']) b[m] = (...a) => { calls.push([t, m]); return b; };
    return b;
  };
  const client = { from: (t) => builder(t), rpc: () => { calls.push(['rpc']); } };
  assert.equal(readOnlyGuard(client, false), client); // dev: untouched
  const g = readOnlyGuard(client, true);
  for (const m of ['insert', 'update', 'upsert', 'delete']) {
    assert.throws(() => g.from('edge_events')[m]({}), /read-only/, m);
  }
  assert.throws(() => g.rpc('anything'), /read-only/);
  assert.deepEqual(calls, []); // nothing reached the client
  g.from('edges_current').select('*').limit(0);
  assert.deepEqual(calls, [['edges_current', 'select'], ['edges_current', 'limit']]);
});
