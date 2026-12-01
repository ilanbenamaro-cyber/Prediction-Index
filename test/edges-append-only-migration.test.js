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

test('schema gate: delete-denied probe, "0019 not applied" exit 2, prod skips LEAVE-ME inserts, recipe names 0019', () => {
  const src = read('scripts/verify-edges-schema.mjs');
  assert.match(src, /classifyDeleteProbe/);
  assert.match(src, /0019 not applied/);
  assert.match(src, /if \(PROD\) \{[\s\S]*skip edge_events \/ edge_anchors LEAVE-ME inserts[\s\S]*\} else \{[\s\S]*MARK[\s\S]*\}/);
  assert.match(src, /0019_edges_append_only\.sql/);
  assert.match(read('scripts/verify-edges.mjs'), /0019_edges_append_only\.sql/);
});
