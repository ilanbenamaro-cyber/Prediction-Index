// test/universe-store.test.js — writeUniverse / writeUniverseSplit / readUniverse (chunked + cached), fake supabase client.
// A table missing from the fake answers like PostgREST does for an unapplied migration (PGRST205).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeUniverse, writeUniverseSplit, readUniverse, _resetUniverseCache, isMissingTable } from '../lib/edges-store.mjs';
import { encodeUniverse, encodeStructures, encodeCal } from '../lib/universe-codec.mjs';
import { runScan } from '../lib/scan-run.mjs';

// in-memory fake with an ordered call log; `failOn(table, op)` returns an error message to inject
function fake({ seed = {}, failOn = () => null, cal = false } = {}) {
  const T = { scan_universe: [], scan_universe_chunks: [], ...(cal ? { scan_universe_cal: [] } : {}), ...seed };
  const log = [];
  const pk = { scan_universe: ['id'], scan_universe_chunks: ['version', 'idx'], scan_universe_cal: ['structures_version'] };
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
      limit(n) { q.rng = [0, n - 1]; return b; },
      maybeSingle() { q.single = true; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    function run() {
      log.push({ t, op: q.op, n: Array.isArray(q.rows) ? q.rows.length : undefined });
      if (!T[t]) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${t}' in the schema cache` } };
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
  assert.deepEqual(r, { ...u, refreshedAt: '2026-12-01T12:00:00Z', cacheHit: false, calCacheHit: false, calSource: 'chunks_no_table' });
});

test('readUniverse: cache hit reads the pointer (+ the cal probe), never the chunks, and carries the fresh refreshedAt', async () => {
  const { c } = await seeded();
  await readUniverse(c, () => {});
  c.log.length = 0;
  c.T.scan_universe[0].refreshed_at = '2026-12-01T12:15:00Z';
  const r = await readUniverse(c, () => {});
  assert.deepEqual(c.log.map((l) => l.t), ['scan_universe', 'scan_universe_cal']);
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

// ── split layout (migration 0030, plan 2.3) ───────────────────────────────────────────────────────────────
const CAL_A = { binsVersion: 'bv', liveBins: { b1: { rate: 0.9 } }, candidates: [{ marketId: 'm1', fee: 0, bestAsk: 0.41 }] };
const CAL_B = { ...CAL_A, candidates: [{ marketId: 'm1', fee: 0, bestAsk: 0.43 }] }; // quotes moved, structures did not
const splitEnc = (u = universe(), { cal = CAL_A, calSuppressed = null } = {}) => ({
  structures: encodeStructures(u), cal: encodeCal({ cal, calSuppressed }),
  combined: () => encodeUniverse({ ...u, cal, calSuppressed }),
});
const writes = (c, t) => c.log.filter((l) => l.t === t && (l.op === 'upsert' || l.op === 'insert')).length;
const silent = () => {};

test('isMissingTable: PGRST205 / 42P01 / schema-cache text; other errors are not', () => {
  assert.equal(isMissingTable({ code: 'PGRST205', message: 'x' }), true);
  assert.equal(isMissingTable({ code: '42P01', message: 'x' }), true);
  assert.equal(isMissingTable({ message: "Could not find the table 'public.scan_universe_cal' in the schema cache" }), true);
  assert.equal(isMissingTable({ code: '42501', message: 'permission denied for table scan_universe_cal' }), false);
  assert.equal(isMissingTable(null), false);
});

test('writeUniverseSplit: first write = chunks + cal row + pointer; chunks hold no cal', async () => {
  const c = fake({ cal: true });
  const e = splitEnc();
  const r = await writeUniverseSplit(e, { events: 9 }, c, silent);
  assert.deepEqual(r, { layout: 'split', chunksWritten: true });
  assert.equal(c.T.scan_universe[0].version, e.structures.version);
  assert.equal(c.T.scan_universe[0].events, 9);
  assert.deepEqual(c.T.scan_universe_cal.map((x) => [x.structures_version, x.version]), [[e.structures.version, e.cal.version]]);
  _resetUniverseCache();
  const u = await readUniverse(c, silent);
  assert.deepEqual(u.cal, CAL_A);
  assert.equal(u.calSource, 'row');
  // the chunk payload alone has no calibration
  assert.ok(c.T.scan_universe_chunks.every((x) => x.version === e.structures.version));
});

test('writeUniverseSplit: cal-only change skips the chunk write, rewrites the cal row and re-stamps the pointer', async () => {
  const c = fake({ cal: true });
  await writeUniverseSplit(splitEnc(), { events: 9 }, c, silent);
  c.T.scan_universe[0].refreshed_at = '2000-01-01T00:00:00.000Z'; // as if the last run was long ago
  c.log.length = 0;
  const e2 = splitEnc(universe(), { cal: CAL_B });
  const r = await writeUniverseSplit(e2, { events: 10 }, c, silent);
  assert.deepEqual(r, { layout: 'split', chunksWritten: false });
  assert.equal(writes(c, 'scan_universe_chunks'), 0, 'no chunk upsert');
  assert.equal(writes(c, 'scan_universe_cal'), 1);
  assert.equal(c.T.scan_universe_cal.length, 1);
  assert.equal(c.T.scan_universe_cal[0].version, e2.cal.version);
  assert.ok(Date.now() - Date.parse(c.T.scan_universe[0].refreshed_at) < 5_000, 'pointer re-stamped');
  assert.equal(c.T.scan_universe[0].events, 10);
});

test('writeUniverseSplit: same version but a chunk went missing -> chunks rewritten', async () => {
  const c = fake({ cal: true });
  const e = splitEnc();
  await writeUniverseSplit(e, { events: 1 }, c, silent);
  c.T.scan_universe_chunks = [];
  const r = await writeUniverseSplit(e, { events: 1 }, c, silent);
  assert.equal(r.chunksWritten, true);
  assert.equal(c.T.scan_universe_chunks.length, e.structures.chunks.length);
});

test('writeUniverseSplit: structures change writes chunks; keeps live + previous version of chunks AND cal rows', async () => {
  const c = fake({ cal: true });
  const [e1, e2, e3] = [1, 2, 3].map((n) => splitEnc(universe(n)));
  const chunkV = () => [...new Set(c.T.scan_universe_chunks.map((r) => r.version))].sort();
  const calV = () => c.T.scan_universe_cal.map((r) => r.structures_version).sort();
  await writeUniverseSplit(e1, { events: 1 }, c, silent);
  assert.equal((await writeUniverseSplit(e2, { events: 1 }, c, silent)).chunksWritten, true);
  assert.deepEqual(chunkV(), [e1.structures.version, e2.structures.version].sort());
  assert.deepEqual(calV(), [e1.structures.version, e2.structures.version].sort());
  await writeUniverseSplit(e3, { events: 1 }, c, silent);
  assert.deepEqual(chunkV(), [e2.structures.version, e3.structures.version].sort());
  assert.deepEqual(calV(), [e2.structures.version, e3.structures.version].sort());
});

test('writeUniverseSplit: cal row lands before the pointer; a cal write failure leaves the pointer (and its age) untouched', async () => {
  const c = fake({ cal: true });
  await writeUniverseSplit(splitEnc(), { events: 1 }, c, silent);
  const before = { ...c.T.scan_universe[0] };
  const order = [];
  const c2 = fake({ cal: true, failOn: (t, op) => { if (op === 'upsert') order.push(t); return null; } });
  await writeUniverseSplit(splitEnc(), { events: 1 }, c2, silent);
  assert.ok(order.indexOf('scan_universe_cal') < order.indexOf('scan_universe'));
  const bad = fake({ cal: true, seed: { scan_universe: [before], scan_universe_chunks: c.T.scan_universe_chunks.map((x) => ({ ...x })), scan_universe_cal: [] },
    failOn: (t, op) => (t === 'scan_universe_cal' && op === 'upsert' ? 'cal 520' : null) });
  await assert.rejects(writeUniverseSplit(splitEnc(universe(), { cal: CAL_B }), { events: 1 }, bad, silent), /cal 520/);
  assert.deepEqual(bad.T.scan_universe[0], before);
});

test('writeUniverseSplit: missing 0030 table -> combined layout (cal in the chunks), loud log', async () => {
  const c = fake(); // no scan_universe_cal
  const logs = [];
  const e = splitEnc();
  const r = await writeUniverseSplit(e, { events: 1 }, c, (m) => logs.push(m));
  assert.equal(r.layout, 'combined');
  assert.ok(logs.some((m) => /UNIVERSE SPLIT OFF/.test(m)));
  assert.equal(c.T.scan_universe[0].version, e.combined().version);
  const u = await readUniverse(c, (m) => logs.push(m));
  assert.deepEqual(u.cal, CAL_A);
  assert.equal(u.calSource, 'chunks_no_table');
  assert.ok(logs.filter((m) => /UNIVERSE SPLIT OFF/.test(m)).length >= 2, 'reader logs too');
});

test('writeUniverseSplit: any other probe error throws (never silently combined)', async () => {
  const c = fake({ cal: true, failOn: (t, op) => (t === 'scan_universe_cal' && op === 'select' ? 'permission denied' : null) });
  await assert.rejects(writeUniverseSplit(splitEnc(), { events: 1 }, c, silent), /permission denied/);
  assert.equal(c.T.scan_universe.length, 0);
});

test('readUniverse (split): chunks only on a structures-version change; unchanged cal costs an empty cal read', async () => {
  const c = fake({ cal: true });
  await writeUniverseSplit(splitEnc(), { events: 1 }, c, silent);
  // chunk selects made by THIS read only (the writer's confirm reads are not the scan's)
  const read = async () => {
    c.log.length = 0;
    const u = await readUniverse(c, silent);
    return { u, chunkReads: c.log.filter((l) => l.t === 'scan_universe_chunks').length };
  };
  const cold = await read();
  assert.equal(cold.chunkReads, 1);
  assert.deepEqual([cold.u.cacheHit, cold.u.calCacheHit, cold.u.calSource], [false, false, 'row']);
  // minute 2: nothing changed
  const warm = await read();
  assert.equal(warm.chunkReads, 0, 'no chunk read on an unchanged version');
  assert.deepEqual([warm.u.cacheHit, warm.u.calCacheHit], [true, true]);
  assert.deepEqual(warm.u.cal, CAL_A);
  // a universe run that moved only the quotes
  await writeUniverseSplit(splitEnc(universe(), { cal: CAL_B }), { events: 1 }, c, silent);
  const calOnly = await read();
  assert.equal(calOnly.chunkReads, 0, 'cal-only change: still no chunk read');
  assert.deepEqual([calOnly.u.cacheHit, calOnly.u.calCacheHit], [true, false]);
  assert.deepEqual(calOnly.u.cal, CAL_B);
  // a structures change
  await writeUniverseSplit(splitEnc(universe(2), { cal: CAL_B }), { events: 1 }, c, silent);
  const moved = await read();
  assert.equal(moved.chunkReads, 1);
  assert.equal(moved.u.cacheHit, false);
  assert.equal(moved.u.structures.length, 2);
  assert.deepEqual(moved.u.cal, CAL_B);
});

test('readUniverse (split): calSuppressed / no-cal rows come through; no row for the version -> the chunks\' own cal', async () => {
  const sup = { reason: 'bins_stale', binsVersion: 'bv' };
  const c = fake({ cal: true });
  await writeUniverseSplit(splitEnc(universe(), { cal: null, calSuppressed: sup }), { events: 1 }, c, silent);
  const u = await readUniverse(c, silent);
  assert.deepEqual(u.calSuppressed, sup);
  assert.equal(u.cal, undefined);
  _resetUniverseCache();
  await writeUniverseSplit(splitEnc(universe(), { cal: null }), { events: 1 }, c, silent);
  const off = await readUniverse(c, silent);
  assert.equal(off.cal, undefined);
  assert.equal(off.calSuppressed, undefined);
  // table present, but the live pointer was written by older code (combined layout, no cal row)
  _resetUniverseCache();
  const { c: legacy } = await seeded({ ...universe(1), cal: CAL_A });
  legacy.T.scan_universe_cal = [];
  const l = await readUniverse(legacy, silent);
  assert.deepEqual(l.cal, CAL_A);
  assert.equal(l.calSource, 'chunks');
});

test('readUniverse (split): corrupted cal row throws (sha) and is not cached', async () => {
  const c = fake({ cal: true });
  await writeUniverseSplit(splitEnc(), { events: 1 }, c, silent);
  const good = c.T.scan_universe_cal[0].sha256;
  c.T.scan_universe_cal[0].sha256 = 'f'.repeat(64);
  await assert.rejects(readUniverse(c, silent), /sha256/);
  c.T.scan_universe_cal[0].sha256 = good;
  assert.equal((await readUniverse(c, silent)).calCacheHit, false);
});

test('D30 freshness on the split path: a skipped chunk write still re-stamps the clock the scan checks; no run -> refused', async () => {
  const c = fake({ cal: true });
  await writeUniverseSplit(splitEnc(), { events: 1 }, c, silent);
  const scanDeps = {
    ingest: { getBooks: async () => new Map() },
    store: { readUniverse: () => readUniverse(c, silent), readCurrent: async () => new Map(), writeScan: async () => {} },
    log: silent,
  };
  // the universe cron stopped 46 min ago: the cached structures must not keep the scan alive
  c.T.scan_universe[0].refreshed_at = new Date(Date.now() - 46 * 60_000).toISOString();
  const stale = await runScan(scanDeps, { budgetMs: 50_000, now: Date.now() });
  assert.equal(stale.status, 'aborted');
  assert.equal(stale.reason, 'universe_stale');
  // the next universe run has unchanged structures: no chunk write, but the pointer is re-stamped -> scan runs
  const r = await writeUniverseSplit(splitEnc(universe(), { cal: CAL_B }), { events: 1 }, c, silent);
  assert.equal(r.chunksWritten, false);
  const ok = await runScan(scanDeps, { budgetMs: 50_000, now: Date.now() });
  assert.equal(ok.status, 'complete');
  assert.equal(ok.universeCacheHit, true);
  assert.equal(ok.universeCalSource, 'row');
});
