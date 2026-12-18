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
  const src = read('scripts/gates/verify-edges-schema.mjs');
  assert.match(src, /classifyDeleteProbe/);
  assert.match(src, /0019 not applied/);
  assert.match(src, /skipped on prod \(read-only\)/);
  assert.match(src, /for \(const t of READ_ONLY \? \[\] : \['edge_events', 'edge_anchors'\]\)/);
  // both clients come from operatorClients (dev-write mode, read-only on a prod target); no direct createClient
  assert.match(src, /operatorClients\(process\.argv\.slice\(2\),\s*\{ mode: 'dev-write', prodReadOnly: true, anon: true/);
  assert.doesNotMatch(src, /createClient\(/);
  assert.match(src, /0019_edges_append_only\.sql/);
  assert.match(read('scripts/gates/verify-edges.mjs'), /0019_edges_append_only\.sql/);
});

test('isProdTarget: read-only when --prod OR the URL targets the prod project', async () => {
  const { isProdTarget, PROD_REF } = await import('../scripts/operator-env.mjs');
  const reexport = await import('../scripts/gates/verify-edges-schema.mjs');
  assert.equal(reexport.isProdTarget, isProdTarget);
  assert.equal(PROD_REF, 'pcmdavmstcwxjpmpmhce');
  const dev = 'https://dxoyxjxcfbgygvjvrrfk.supabase.co';
  const prod = 'https://pcmdavmstcwxjpmpmhce.supabase.co';
  const flag = isProdTarget({ argv: ['--prod'], url: dev });
  assert.equal(flag.readOnly, true); assert.match(flag.reason, /--prod/);
  const ref = isProdTarget({ argv: [], url: `${prod}/` });
  assert.equal(ref.readOnly, true); assert.match(ref.reason, /prod ref/);
  assert.equal(isProdTarget({ argv: [], url: 'https://PCMDAVMSTCWXJPMPMHCE.supabase.co' }).readOnly, true);
  const d = isProdTarget({ argv: [], url: dev, prodUrl: prod });
  assert.equal(d.readOnly, false); assert.equal(d.reason, null);
  const custom = isProdTarget({ argv: [], url: 'https://db.example.com/', prodUrl: 'https://db.example.com' });
  assert.equal(custom.readOnly, true); assert.match(custom.reason, /PROD_SUPABASE_URL/);
  // unparseable URL never silently downgrades a flagged run
  assert.equal(isProdTarget({ argv: ['--prod'], url: 'not a url' }).readOnly, true);
  assert.equal(isProdTarget({ argv: [], url: undefined }).readOnly, false);
});

test('schema gate: guard and skips key off the resolved policy (prod target), not the --prod flag alone', () => {
  const src = read('scripts/gates/verify-edges-schema.mjs');
  assert.match(src, /readOnly: READ_ONLY, reason \} = operatorClients\(/);
  assert.match(src, /for \(const t of READ_ONLY \? \[\] : \['edge_events', 'edge_anchors'\]\)/);
  assert.match(src, /read-only mode: \$\{reason\}/);
});
