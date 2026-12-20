// test/read-only-client.test.js — the one read-only guard (lib/read-only-client.mjs), the operator-env client
// policy, and the inventory: every script that talks to Supabase is read-only by construction, dev-only, or an
// explicit mint/apply tool (CQ P1-10). Hermetic: a fake fetch records requests; nothing leaves the process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { assertReadOnlyRequest, readOnlyFetch, readOnlyClient, createReadOnlyClient, isReadOnlyClient, MUTATING_METHODS } from '../lib/read-only-client.mjs';
import { clientPolicy } from '../scripts/operator-env.mjs';

const URL_ = 'https://example.supabase.co';
function fakeFetch() {
  const calls = [];
  const f = async (input, init = {}) => {
    calls.push(`${String(init.method ?? 'GET').toUpperCase()} ${new URL(typeof input === 'string' ? input : input.url).pathname}`);
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json', 'content-range': '*/0' } });
  };
  return { f, calls };
}
const guarded = (allowRpc = []) => {
  const { f, calls } = fakeFetch();
  const c = createReadOnlyClient(createClient, URL_, 'k', { auth: { persistSession: false }, global: { fetch: f } }, { allowRpc, label: 'test' });
  return { c, calls };
};

test('insert / update / upsert / delete throw before any request, on every table', async () => {
  const { c, calls } = guarded();
  assert.deepEqual([...MUTATING_METHODS], ['insert', 'update', 'upsert', 'delete']);
  assert.throws(() => c.from('edge_events').insert({ a: 1 }), /READ-ONLY GUARD: refused insert on edge_events/);
  assert.throws(() => c.from('markets').update({ a: 1 }), /refused update on markets/);
  assert.throws(() => c.from('markets').upsert({ a: 1 }), /refused upsert on markets/);
  assert.throws(() => c.from('markets').delete(), /refused delete on markets/);
  assert.throws(() => c.schema('public').from('markets').delete(), /refused delete on markets/);
  assert.deepEqual(calls, []);
});

test('rpc: a non-allow-listed name throws; an allow-listed one goes out as POST /rest/v1/rpc/<name>', async () => {
  const { c, calls } = guarded(['record_counts']);
  assert.throws(() => c.rpc('acquire_lease', {}), /refused rpc acquire_lease/);
  assert.throws(() => c.rpc('grants_report'), /refused rpc grants_report/);
  assert.deepEqual(calls, []);
  const r = await c.rpc('record_counts');
  assert.equal(r.error, null);
  assert.deepEqual(calls, ['POST /rest/v1/rpc/record_counts']);
});

test('select (with filters, ranges, head counts) passes through to GET/HEAD', async () => {
  const { c, calls } = guarded();
  const a = await c.from('edges_current').select('*').limit(0);
  assert.equal(a.error, null);
  await c.from('markets').select('id', { count: 'exact', head: true }).eq('id', 'x');
  await c.from('markets').select('id').order('id').range(0, 999);
  assert.deepEqual(calls, ['GET /rest/v1/edges_current', 'HEAD /rest/v1/markets', 'GET /rest/v1/markets']);
  assert.equal(isReadOnlyClient(c), true);
});

test('every other client surface (auth, storage, functions, channel) is refused (deny-by-default)', () => {
  const { c } = guarded();
  assert.throws(() => c.auth.admin, /refused client\.auth\.admin/);
  assert.throws(() => c.storage.from, /refused client\.storage/);
  assert.throws(() => c.functions.invoke, /refused client\.functions/);
  assert.throws(() => c.channel('x'), /refused client\.channel\(\)/);
  assert.equal(typeof c.then, 'undefined'); // awaiting the client does not call anything
});

test('transport layer: GET/HEAD pass; POST only to an allow-listed rpc; PATCH/DELETE/PUT and table POST refused', () => {
  const U = `${URL_}/rest/v1`;
  assert.doesNotThrow(() => assertReadOnlyRequest('GET', `${U}/x`));
  assert.doesNotThrow(() => assertReadOnlyRequest(undefined, `${U}/x`));
  assert.doesNotThrow(() => assertReadOnlyRequest('head', `${U}/x`));
  assert.doesNotThrow(() => assertReadOnlyRequest('POST', `${U}/rpc/a`, ['a']));
  for (const m of ['POST', 'PATCH', 'PUT', 'DELETE']) assert.throws(() => assertReadOnlyRequest(m, `${U}/markets`, ['a']), /READ-ONLY GUARD/);
  assert.throws(() => assertReadOnlyRequest('POST', `${U}/rpc/b`, ['a']), /refused POST \/rest\/v1\/rpc\/b/);
  assert.throws(() => assertReadOnlyRequest('POST', `${URL_}/auth/v1/admin/users`, ['a']), /READ-ONLY GUARD/);
  assert.throws(() => assertReadOnlyRequest('POST', 'not a url', ['a']), /READ-ONLY GUARD/);
});

test('transport layer catches a write that bypasses the client proxy (raw client under the guarded fetch)', async () => {
  const { f, calls } = fakeFetch();
  const raw = createClient(URL_, 'k', { auth: { persistSession: false }, global: { fetch: readOnlyFetch(f, { label: 't' }) } });
  const r = await raw.from('markets').insert({ id: 'x' });
  assert.ok(r.error, 'the insert must fail');
  assert.match(String(r.error.message), /READ-ONLY GUARD/);
  assert.deepEqual(calls, []);
});

test('readOnlyClient rejects a non-client', () => {
  assert.throws(() => readOnlyClient({}), /not a supabase client/);
  const { f } = fakeFetch();
  const wrapped = readOnlyClient(createClient(URL_, 'k', { global: { fetch: f }, auth: { persistSession: false } }));
  assert.equal(isReadOnlyClient(wrapped), true);
});

test('operator-env clientPolicy: read gates always read-only and refuse --apply; apply mode writes only with --apply', () => {
  assert.deepEqual(clientPolicy({ mode: 'read', apply: false, prodTarget: true }), { readOnly: true, refuse: null, reason: 'read-only gate' });
  assert.equal(clientPolicy({ mode: 'read', apply: false, prodTarget: false }).readOnly, true);
  assert.match(clientPolicy({ mode: 'read', apply: true, prodTarget: false }).refuse, /read-only/);
  assert.equal(clientPolicy({ mode: 'apply', apply: false, prodTarget: true }).readOnly, true);
  assert.equal(clientPolicy({ mode: 'apply', apply: true, prodTarget: true }).readOnly, false);
  assert.equal(clientPolicy({ mode: 'dev-write', apply: false, prodTarget: false }).readOnly, false);
  assert.match(clientPolicy({ mode: 'dev-write', apply: false, prodTarget: true }).refuse, /dev-only/);
  assert.deepEqual(clientPolicy({ mode: 'dev-write', apply: false, prodTarget: true, prodReadOnly: true }), {
    readOnly: true,
    refuse: null,
    reason: 'prod target: read-only',
  });
  assert.match(clientPolicy({ mode: 'dev-write', apply: true, prodTarget: false }).refuse, /no --apply/);
  assert.throws(() => clientPolicy({ mode: 'yolo' }), /unknown mode/);
});

// ── inventory: every script that builds a Supabase client is classified; a new one must pick a class ──────────
// scripts/operator-env.mjs (the factory itself, not a consumer) is the only module left at the top of scripts/.
const SCRIPT_DIRS = ['gates', 'ops', 'dry', 'dev'];
const SCRIPTS = SCRIPT_DIRS.flatMap((d) =>
  readdirSync(new URL(`../scripts/${d}/`, import.meta.url))
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => `scripts/${d}/${f}`),
);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
// the read-only gates and dry runs: operatorClients in (default) 'read' mode, or createReadOnlyClient for every client
const READ_GATES = [
  'scripts/gates/verify-edges.mjs',
  'scripts/gates/verify-migrations.mjs',
  'scripts/gates/verify-calibration.mjs',
  'scripts/gates/verify-scores.mjs',
  'scripts/gates/verify-plausibility.mjs',
  'scripts/gates/verify-grants.mjs',
  'scripts/dry/calibration-candidates-dry.mjs',
  'scripts/dry/survey-plausibility.mjs',
  'scripts/dry/depth-survey.mjs',
  'scripts/dry/measure-egress.mjs',
  'scripts/dry/measure-track-record.mjs',
  'scripts/dry/stored-shape-changes.mjs',
  'scripts/dry/close-grace-replay.mjs',
  'scripts/dry/score-settled-compare.mjs',
  'scripts/dry/fee-worst-case-dry.mjs',
  'scripts/dry/resolution-risk-dry.mjs',
  'scripts/dry/welcome-snapshot.mjs',
];
// operator mutations with a dry run: operatorClients mode 'apply' (read-only unless --apply)
const APPLY_TOOLS = ['scripts/ops/gc-browse-markets.mjs', 'scripts/ops/record-supersede.mjs', 'scripts/ops/calibration-backfill.mjs'];
// the mint IS the write (owner-run, prints its target first): resolveTarget + a raw client, by design
const MINT_TOOLS = ['scripts/ops/create-invite-code.mjs', 'scripts/ops/create-org-code.mjs'];
const touchesSupabase = (src) => /@supabase\/supabase-js|operatorClients\(/.test(src);

test('inventory: every Supabase-using script is a read gate, an apply tool, a dev-only fixture gate, or a mint', () => {
  const dev = [];
  for (const p of SCRIPTS) {
    const src = read(p);
    if (!touchesSupabase(src)) continue;
    if (READ_GATES.includes(p) || APPLY_TOOLS.includes(p) || MINT_TOOLS.includes(p)) continue;
    const devOnly = /assertDevTarget\(/.test(src) || /mode: 'dev-write'/.test(src);
    assert.ok(devOnly, `${p} builds a Supabase client but is unclassified: use operatorClients (read/apply) or assertDevTarget`);
    dev.push(p);
  }
  assert.ok(dev.length >= 10, `dev-only fixture gates found: ${dev.length}`);
});

test('read gates: no raw client — every client is operatorClients (read mode) or createReadOnlyClient', () => {
  for (const p of READ_GATES) {
    const src = read(p);
    const raw = (src.match(/\bcreateClient\(/g) ?? []).length;
    const wrappedRaw = (src.match(/createReadOnlyClient\(createClient,/g) ?? []).length;
    assert.equal(raw, 0, `${p}: no bare createClient( — use createReadOnlyClient(createClient, …) or operatorClients`);
    assert.ok(/operatorClients\(/.test(src) || wrappedRaw > 0, `${p} gets no guarded client`);
    assert.doesNotMatch(src, /mode: '(apply|dev-write)'/, `${p} is a read gate`);
    assert.doesNotMatch(src, /resolveTarget\([^)]*\)[\s\S]{0,200}serviceKey/, `${p} must not take the raw service key`);
  }
});

test('apply tools: operatorClients mode apply, no raw createClient', () => {
  for (const p of APPLY_TOOLS) {
    const src = read(p);
    assert.match(src, /operatorClients\([\s\S]{0,160}mode: 'apply'/, p);
    assert.doesNotMatch(src, /createClient\(/, p);
  }
});

test('dev-only fixture gates call assertDevTarget BEFORE their first createClient(', () => {
  for (const p of SCRIPTS) {
    const src = read(p);
    if (!/assertDevTarget\(/.test(src)) continue;
    const at = src.indexOf('assertDevTarget(URL') >= 0 ? src.indexOf('assertDevTarget(URL') : src.indexOf('assertDevTarget(process');
    const first = src.search(/createClient\((URL|process)/);
    assert.ok(at >= 0, `${p}: assertDevTarget call`);
    if (first >= 0) assert.ok(at < first, `${p}: assertDevTarget must run before the first client`);
  }
});

test('scripts/ holds only operator-env.mjs at the top; everything else sits in gates/ ops/ dry/ dev/', () => {
  const top = readdirSync(new URL('../scripts/', import.meta.url), { withFileTypes: true });
  assert.deepEqual(
    top.filter((e) => e.isFile()).map((e) => e.name),
    ['operator-env.mjs'],
  );
  assert.deepEqual(
    top
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort(),
    [...SCRIPT_DIRS].sort(),
  );
  for (const p of READ_GATES.concat(APPLY_TOOLS, MINT_TOOLS)) assert.ok(SCRIPTS.includes(p), `${p} is listed but missing`);
  // every gate has exactly one `npm run gate:<name>` entry (name = file minus verify-), and nothing else is a gate:
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const want = Object.fromEntries(
    SCRIPTS.filter((p) => p.startsWith('scripts/gates/')).map((p) => [`gate:${p.slice('scripts/gates/verify-'.length, -'.mjs'.length)}`, `node ${p}`]),
  );
  const have = Object.fromEntries(Object.entries(pkg.scripts).filter(([k]) => k.startsWith('gate:')));
  assert.deepEqual(have, want);
});
