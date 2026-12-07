// test/universe-store.test.js — writeUniverse / readUniverse (chunked + cached), fake supabase client.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeUniverse, readUniverse, _resetUniverseCache } from '../lib/edges-store.mjs';
import { encodeUniverse } from '../lib/universe-codec.mjs';

// in-memory fake with an ordered call log; `failOn(table, op)` returns an error message to inject
function fake({ seed = {}, failOn = () => null } = {}) {
  const T = { scan_universe: [], scan_universe_chunks: [], ...seed };
  const log = [];
  const pk = { scan_universe: ['id'], scan_universe_chunks: ['version', 'idx'] };
  const from = (t) => {
    const q = { op: 'select', rows: null, filters: [], ord: null, rng: null, single: false, opts: {} };
    const b = {
      insert(rows) { q.op = 'insert'; q.rows = rows; return b; },
      upsert(rows, opts) { q.op = 'upsert'; q.rows = Array.isArray(rows) ? rows : [rows]; q.opts = opts ?? {}; return b; },
      update(row) { q.op = 'update'; q.rows = row; return b; },
      select() { return b; },
      delete() { q.op = 'delete'; return b; },
      eq(c, v) { q.filters.push((r) => r[c] === v); return b; },
      neq(c, v) { q.filters.push((r) => r[c] !== v); return b; },
      order(c, o) { q.ord = [c, o?.ascending !== false]; return b; },
      range(a, z) { q.rng = [a, z]; return b; },
      maybeSingle() { q.single = true; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    function run() {
      log.push({ t, op: q.op, n: Array.isArray(q.rows) ? q.rows.length : undefined });
      const msg = failOn(t, q.op, log.filter((l) => l.t === t && l.op === q.op).length);
      if (msg === 'NOOP') return { data: null, error: null }; // silently ignored write
      if (msg) return { data: null, error: { message: msg } };
      if (q.op === 'insert' || q.op === 'upsert') {
        for (const r of q.rows) {
          const i = T[t].findIndex((x) => pk[t].every((k) => x[k] === r[k]));
          if (i < 0) T[t].push({ ...r }); else T[t][i] = { ...T[t][i], ...r };
        }
        return { data: null, error: null };
      }
      if (q.op === 'update') {
        for (const r of T[t]) if (q.filters.every((f) => f(r))) Object.assign(r, q.rows);
        return { data: null, error: null };
      }
      if (q.op === 'delete') { T[t] = T[t].filter((r) => !q.filters.every((f) => f(r))); return { data: null, error: null }; }
      let d = T[t].filter((r) => q.filters.every((f) => f(r)));
      if (q.ord) { const [c, asc] = q.ord; d = [...d].sort((x, y) => (x[c] < y[c] ? -1 : 1) * (asc ? 1 : -1)); }
      if (q.rng) d = d.slice(q.rng[0], q.rng[1] + 1);
      return { data: q.single ? (d[0] ?? null) : d, error: null };
    }
    return b;
  };
  return { from, T, log };
}

const universe = (n = 1) => ({
  structures: Array.from({ length: n }, (_, i) => ({ family: 'deadline', eventId: `e${i}`, legs: [{ yesToken: `y${i}`, noToken: `n${i}`, fee: 0 }] })),
  feeSchedules: [{ feesEnabled: false }],
  events: 3,
});
// re-split an encoded payload into many small chunks (exercises batching without a 900 KB fixture)
const withChunks = (enc, chunks) => ({ ...enc, chunks });

beforeEach(() => _resetUniverseCache());

test('writeUniverse: chunks first (batches <= 5), then pointer, then old chunks deleted', async () => {
  const enc = encodeUniverse(universe());
  const many = withChunks(enc, enc.chunks[0].match(/.{1,10}/g)); // ~ N small chunks
  const c = fake({ seed: { scan_universe_chunks: [{ version: 'old', idx: 0, data: 'x' }] } });
  await writeUniverse(many, { events: 3 }, c);
  const ops = c.log.map((l) => `${l.t}:${l.op}`);
  const firstPtr = ops.indexOf('scan_universe:upsert');
  const lastChunkWrite = ops.lastIndexOf('scan_universe_chunks:upsert');
  assert.ok(lastChunkWrite < firstPtr, 'every chunk write precedes the pointer flip');
  assert.ok(ops.indexOf('scan_universe_chunks:delete') > firstPtr, 'old chunks deleted after pointer flip');
  assert.ok(c.log.filter((l) => l.t === 'scan_universe_chunks' && l.op === 'upsert').every((l) => l.n <= 5));
  assert.ok(many.chunks.length > 5);
  assert.deepEqual(c.T.scan_universe_chunks.filter((r) => r.version === enc.version).map((r) => r.idx), many.chunks.map((_, i) => i));
  assert.equal(c.T.scan_universe_chunks.some((r) => r.version === 'old'), false); // no pointer -> 'old' is an orphan
  const p = c.T.scan_universe[0];
  assert.equal(p.id, 1);
  assert.equal(p.version, enc.version);
  assert.equal(p.sha256, enc.sha256);
  assert.equal(p.chunk_count, many.chunks.length);
  assert.equal(p.gz_bytes, enc.gzBytes);
  assert.equal(p.events, 3);
  assert.ok(Date.parse(p.refreshed_at) > 0);
});

test('writeUniverse: chunk insert failure -> throws, pointer untouched, old chunks kept', async () => {
  const enc = encodeUniverse(universe());
  const many = withChunks(enc, enc.chunks[0].match(/.{1,10}/g));
  const oldPtr = { id: 1, version: 'old', sha256: 's', chunk_count: 1, gz_bytes: 1, events: 1, refreshed_at: '2026-01-01T00:00:00Z' };
  const c = fake({
    seed: { scan_universe: [{ ...oldPtr }], scan_universe_chunks: [{ version: 'old', idx: 0, data: 'x' }] },
    failOn: (t, op, n) => (t === 'scan_universe_chunks' && op === 'upsert' && n === 2 ? 'boom 520' : null),
  });
  await assert.rejects(writeUniverse(many, { events: 3 }, c), /writeUniverse.*chunks.*boom 520/);
  assert.deepEqual(c.T.scan_universe, [oldPtr]);
  assert.ok(c.T.scan_universe_chunks.some((r) => r.version === 'old'));
  assert.equal(c.log.some((l) => l.op === 'delete'), false);
});

test('writeUniverse: pointer failure -> throws, old chunks NOT deleted', async () => {
  const enc = encodeUniverse(universe());
  const c = fake({
    seed: { scan_universe_chunks: [{ version: 'old', idx: 0, data: 'x' }] },
    failOn: (t, op) => (t === 'scan_universe' && op === 'upsert' ? 'ptr down' : null),
  });
  await assert.rejects(writeUniverse(enc, { events: 3 }, c), /pointer.*ptr down/);
  assert.ok(c.T.scan_universe_chunks.some((r) => r.version === 'old'));
});

test('writeUniverse: pointer that does not read back as the new version throws', async () => {
  const enc = encodeUniverse(universe());
  const c = fake({ failOn: (t, op) => (t === 'scan_universe' && op === 'upsert' ? 'NOOP' : null) });
  await assert.rejects(writeUniverse(enc, { events: 3 }, c), /pointer/);
});

test('writeUniverse: cleanup failure after the flip does not throw (new universe is live)', async () => {
  const enc = encodeUniverse(universe());
  const c = fake({ failOn: (t, op) => (t === 'scan_universe_chunks' && op === 'delete' ? 'del down' : null) });
  const r = await writeUniverse(enc, { events: 3 }, c);
  assert.match(r.cleanupError, /del down/);
  assert.equal(c.T.scan_universe[0].version, enc.version);
});

async function seeded(u = universe(), splitEvery = 0) {
  const enc = encodeUniverse(u);
  const chunks = splitEvery ? enc.chunks[0].match(new RegExp(`.{1,${splitEvery}}`, 'g')) : enc.chunks;
  const c = fake({
    seed: {
      scan_universe: [{ id: 1, version: enc.version, sha256: enc.sha256, chunk_count: chunks.length, refreshed_at: '2026-12-01T12:00:00Z' }],
      scan_universe_chunks: chunks.map((data, idx) => ({ version: enc.version, idx, data })),
    },
  });
  return { c, enc, chunks };
}

test('readUniverse: round-trips, returns { structures, feeSchedules, refreshedAt }', async () => {
  const { c } = await seeded(universe(3), 20);
  const r = await readUniverse(c);
  const { events, ...u } = universe(3);
  assert.deepEqual(r, { ...u, refreshedAt: '2026-12-01T12:00:00Z', cacheHit: false });
});

test('readUniverse: cache hit costs exactly one (pointer) query and carries the fresh refreshedAt', async () => {
  const { c } = await seeded();
  await readUniverse(c);
  c.log.length = 0;
  c.T.scan_universe[0].refreshed_at = '2026-12-01T12:15:00Z';
  const r = await readUniverse(c);
  assert.equal(c.log.length, 1);
  assert.equal(c.log[0].t, 'scan_universe');
  assert.equal(r.refreshedAt, '2026-12-01T12:15:00Z');
  assert.equal(r.cacheHit, true);
  assert.equal(r.structures.length, 1);
});

test('readUniverse: version change refetches chunks', async () => {
  const a = await seeded(universe(1));
  await readUniverse(a.c);
  const b = await seeded(universe(2));
  const r = await readUniverse(b.c);
  assert.equal(r.cacheHit, false);
  assert.equal(r.structures.length, 2);
});

test('readUniverse: chunk count mismatch throws', async () => {
  const { c } = await seeded(universe(), 20);
  c.T.scan_universe[0].chunk_count += 1;
  await assert.rejects(readUniverse(c), /chunk/);
});

test('readUniverse: sha mismatch throws and is not cached', async () => {
  const { c } = await seeded();
  const good = c.T.scan_universe[0].sha256;
  c.T.scan_universe[0].sha256 = 'f'.repeat(64);
  await assert.rejects(readUniverse(c), /sha256/);
  c.T.scan_universe[0].sha256 = good;
  assert.equal((await readUniverse(c)).cacheHit, false);
});

test('readUniverse: no pointer row, or legacy row without version -> null', async () => {
  assert.equal(await readUniverse(fake()), null);
  assert.equal(await readUniverse(fake({ seed: { scan_universe: [{ id: 1, version: null, refreshed_at: 'x' }] } })), null);
});

test('writeUniverse keeps the immediately previous version; a third write drops the first', async () => {
  const e1 = encodeUniverse(universe(1)), e2 = encodeUniverse(universe(2)), e3 = encodeUniverse(universe(3));
  const c = fake();
  const versions = () => [...new Set(c.T.scan_universe_chunks.map((r) => r.version))].sort();
  await writeUniverse(e1, { events: 1 }, c);
  await writeUniverse(e2, { events: 1 }, c);
  assert.deepEqual(versions(), [e1.version, e2.version].sort());
  await writeUniverse(e3, { events: 1 }, c);
  assert.deepEqual(versions(), [e2.version, e3.version].sort());
});

test('readUniverse: legacy pointer without version -> null and a loud log line', async () => {
  const warns = [];
  const orig = console.warn;
  console.warn = (...a) => { warns.push(a.join(' ')); };
  try {
    assert.equal(await readUniverse(fake({ seed: { scan_universe: [{ id: 1, version: null, refreshed_at: 'x' }] } })), null);
  } finally { console.warn = orig; }
  assert.ok(warns.some((w) => /pointer has no version/.test(w)));
});

test('readUniverse: carries calibration `cal` on a cold read and on a cache hit (phase 2)', async () => {
  const cal = { binsVersion: 'bv', liveBins: { 'sports|10|H2': { rate: 0.95 } }, candidates: [{ marketId: 'm1' }] };
  const { c } = await seeded({ ...universe(1), cal });
  const cold = await readUniverse(c);
  assert.deepEqual(cold.cal, cal);
  const warm = await readUniverse(c);
  assert.equal(warm.cacheHit, true);
  assert.deepEqual(warm.cal, cal);
});
