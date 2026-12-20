// test/cron-run.test.js — lease semantics (fake twin of 0026) and the withCronJob wrapper (pure, hermetic).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withCronJob, CRON_LEASE_TTL_S, compactSummary, outcomeForStatus, MISSING_SCHEMA_LOG } from '../lib/cron-run.mjs';
import { isMissingSchemaError } from '../lib/cron-store.mjs';
import { makeFakeCronStore } from './helpers/fake-cron-store.mjs';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const quietLog = () => {
  const lines = [];
  return { lines, error: (...a) => lines.push(a.join(' ')) };
};

test('lease: two holders — the second is refused while the first holds it', async () => {
  let t = 1_000_000;
  const s = makeFakeCronStore({ clock: () => t });
  assert.equal(await s.acquireLease('scan', A, 90), true);
  assert.equal(await s.acquireLease('scan', B, 90), false);
  assert.equal(await s.acquireLease('scan', A, 90), false, 'not re-entrant either');
  assert.equal(s.leases.get('scan').holder, A);
  assert.equal(await s.acquireLease('universe', B, 90), true, 'keys are independent');
});

test('lease: expiry — taken over strictly after expires_at, not at it', async () => {
  let t = 1_000_000;
  const s = makeFakeCronStore({ clock: () => t });
  assert.equal(await s.acquireLease('scan', A, 90), true);
  t += 90_000;
  assert.equal(await s.acquireLease('scan', B, 90), false, 'expires_at < now() is strict');
  t += 1;
  assert.equal(await s.acquireLease('scan', B, 90), true);
  assert.equal(s.leases.get('scan').holder, B);
  assert.equal(await s.releaseLease('scan', A), false, 'the expired holder cannot release the new lease');
  assert.equal(s.leases.get('scan').holder, B);
});

test('lease: release by a non-holder is ignored; by the holder it frees the key', async () => {
  const s = makeFakeCronStore({ clock: () => 5 });
  await s.acquireLease('score', A, 300);
  assert.equal(await s.releaseLease('score', B), false);
  assert.equal(s.leases.get('score').holder, A);
  assert.equal(await s.releaseLease('score', A), true);
  assert.equal(s.leases.has('score'), false);
  assert.equal(await s.acquireLease('score', B, 300), true);
});

test('lease TTLs: the approved values, each ≥ its route maxDuration', () => {
  assert.deepEqual(
    { ...CRON_LEASE_TTL_S },
    {
      scan: 90,
      universe: 1200,
      score: 300,
      'calibration-refresh': 360,
      snapshot: 360,
      backfill: 360,
    },
  );
  const maxDuration = { scan: 60, universe: 300, score: 60, 'calibration-refresh': 300, snapshot: 60, backfill: 300 };
  for (const [job, ttl] of Object.entries(CRON_LEASE_TTL_S)) assert.ok(ttl >= maxDuration[job], job);
});

test('withCronJob: ok run — heartbeat start then end with rss + ms, last_ok set, lease released', async () => {
  let t = 10_000;
  const s = makeFakeCronStore({ clock: () => t });
  const r = await withCronJob(
    'scan',
    90,
    async () => {
      assert.equal(s.leases.get('scan').holder, A, 'lease held during the work');
      t += 1234;
      return { status: 200, body: { status: 'complete', edges: 3 }, summary: { status: 'complete', edges: 3, big: { x: 1 } } };
    },
    { store: s, holder: A, now: () => t, rss: () => 4242, log: quietLog() },
  );
  assert.deepEqual(r, { status: 200, body: { status: 'complete', edges: 3 } });
  assert.deepEqual(s.writes[0], { job: 'scan', last_start: new Date(10_000).toISOString(), last_status: 'running' });
  assert.deepEqual(s.writes[1], {
    job: 'scan',
    last_status: 'ok',
    last_ok: new Date(11_234).toISOString(),
    summary: { status: 'complete', edges: 3, httpStatus: 200, rss: 4242, ms: 1234 },
  });
  assert.equal(s.leases.has('scan'), false);
  assert.deepEqual(
    s.calls.map((c) => c[0]),
    ['acquire', 'heartbeat', 'heartbeat', 'release'],
  );
});

test('withCronJob: lease held → 200 skipped_locked, fn not called, NOTHING written', async () => {
  const s = makeFakeCronStore({ clock: () => 0 });
  await s.acquireLease('scan', B, 90);
  let ran = false;
  const r = await withCronJob(
    'scan',
    90,
    async () => {
      ran = true;
      return { status: 200, body: {} };
    },
    { store: s, holder: A, log: quietLog() },
  );
  assert.deepEqual(r, { status: 200, body: { status: 'skipped_locked', job: 'scan' } });
  assert.equal(ran, false);
  assert.equal(s.writes.length, 0);
  assert.equal(s.leases.get('scan').holder, B, 'the other holder keeps its lease (no release by a non-holder)');
  assert.deepEqual(
    s.calls.map((c) => c[0]),
    ['acquire', 'acquire'],
    "B's acquire, then the refused one only",
  );
});

test('withCronJob: two overlapping runs → exactly one does the work, the other skips', async () => {
  const s = makeFakeCronStore({ clock: () => 0 });
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let work = 0;
  const fn = async () => {
    work++;
    await gate;
    return { status: 200, body: { status: 'complete' } };
  };
  const p1 = withCronJob('scan', 90, fn, { store: s, log: quietLog() });
  const p2 = withCronJob('scan', 90, fn, { store: s, log: quietLog() });
  const second = await p2;
  release();
  const first = await p1;
  assert.equal(work, 1);
  assert.deepEqual([first.body.status, second.body.status].sort(), ['complete', 'skipped_locked']);
  assert.equal(s.leases.has('scan'), false);
});

test('withCronJob: 503 → aborted (last_ok untouched), throw → 500 internal + error; lease released both times', async () => {
  const s = makeFakeCronStore({ clock: () => 0 });
  s.heartbeats.set('score', { job: 'score', last_ok: '2026-01-01T00:00:00.000Z' });
  const log = quietLog();
  const a = await withCronJob('score', 300, async () => ({ status: 503, body: { status: 'aborted', reason: 'x' } }), { store: s, log, rss: () => 1 });
  assert.equal(a.status, 503);
  assert.equal(s.writes.at(-1).last_status, 'aborted');
  assert.equal('last_ok' in s.writes.at(-1), false);
  assert.equal(s.heartbeats.get('score').last_ok, '2026-01-01T00:00:00.000Z');
  const e = await withCronJob(
    'score',
    300,
    async () => {
      throw new Error('db exploded at https://x key=sk');
    },
    { store: s, log, rss: () => 1 },
  );
  assert.equal(e.status, 500);
  assert.equal(e.body.error, 'internal');
  assert.match(e.body.ref, /^[0-9a-f]{8}$/);
  assert.ok(!JSON.stringify(e.body).includes('exploded'));
  assert.equal(s.writes.at(-1).last_status, 'error');
  assert.equal(s.leases.has('score'), false);
});

test('withCronJob: migration 0026 missing → the run still happens, no lease, loud log', async () => {
  const s = makeFakeCronStore({ missing: true });
  const log = quietLog();
  let ran = false;
  const r = await withCronJob(
    'universe',
    1200,
    async () => {
      ran = true;
      return { status: 200, body: { status: 'complete' } };
    },
    { store: s, log },
  );
  assert.equal(ran, true);
  assert.deepEqual(r, { status: 200, body: { status: 'complete' } });
  assert.ok(
    log.lines.some((l) => l.includes(MISSING_SCHEMA_LOG)),
    'logged loudly',
  );
  assert.deepEqual(
    s.calls.map((c) => c[0]),
    ['acquire'],
    'no heartbeat/release attempts once degraded',
  );
});

test('withCronJob: a non-missing lease error aborts (503 lease_unavailable, no work, no error text)', async () => {
  const s = makeFakeCronStore();
  s.acquireLease = async () => {
    throw Object.assign(new Error('connection reset by 10.0.0.1'), { code: 'ECONNRESET' });
  };
  let ran = false;
  const r = await withCronJob(
    'scan',
    90,
    async () => {
      ran = true;
      return { status: 200, body: {} };
    },
    { store: s, log: quietLog() },
  );
  assert.equal(ran, false);
  assert.equal(r.status, 503);
  assert.equal(r.body.status, 'aborted');
  assert.equal(r.body.reason, 'lease_unavailable');
  assert.ok(!JSON.stringify(r.body).includes('10.0.0.1'));
});

test('withCronJob: heartbeat write failure does not fail the run; release still happens', async () => {
  const s = makeFakeCronStore();
  s.writeHeartbeat = async () => {
    throw new Error('timeout');
  };
  const log = quietLog();
  const r = await withCronJob('snapshot', 360, async () => ({ status: 200, body: { ok: 1 } }), { store: s, log });
  assert.equal(r.status, 200);
  assert.equal(s.leases.has('snapshot'), false);
  assert.ok(log.lines.some((l) => l.includes('heartbeat write failed')));
});

test('withCronJob: background work keeps the lease until it ends, then writes the end heartbeat and releases', async () => {
  const s = makeFakeCronStore();
  const tasks = [];
  const r = await withCronJob(
    'backfill',
    360,
    async () => ({
      status: 202,
      body: { accepted: true },
      background: async () => ({ status: 200, summary: { written: 7 } }),
    }),
    { store: s, leaseKey: 'backfill:m1', schedule: (t) => tasks.push(t), log: quietLog(), rss: () => 9 },
  );
  assert.deepEqual(r, { status: 202, body: { accepted: true } });
  assert.equal(s.leases.has('backfill:m1'), true, 'still held while the background work is pending');
  const again = await withCronJob('backfill', 360, async () => ({ status: 202, body: {} }), {
    store: s,
    leaseKey: 'backfill:m1',
    schedule: (t) => tasks.push(t),
    log: quietLog(),
  });
  assert.equal(again.body.status, 'skipped_locked');
  const other = await withCronJob('backfill', 360, async () => ({ status: 200, body: {} }), { store: s, leaseKey: 'backfill:m2', log: quietLog() });
  assert.equal(other.status, 200, 'another market is not blocked');
  await tasks[0]();
  assert.equal(s.leases.has('backfill:m1'), false);
  const end = s.writes.at(-1); // m1's end heartbeat is written last, after its background work
  assert.equal(end.last_status, 'ok');
  assert.equal(end.summary.written, 7);
});

test('compactSummary keeps short scalars only; outcomeForStatus maps HTTP status', () => {
  assert.deepEqual(compactSummary({ a: 1, b: 'x', c: null, d: true, e: { f: 1 }, g: [1], h: 'y'.repeat(201), i: NaN }), { a: 1, b: 'x', c: null, d: true });
  assert.deepEqual(compactSummary(null), {});
  assert.equal(Object.keys(compactSummary(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i])))).length, 40);
  assert.equal(outcomeForStatus(200), 'ok');
  assert.equal(outcomeForStatus(202), 'ok');
  assert.equal(outcomeForStatus(503), 'aborted');
  assert.equal(outcomeForStatus(500), 'error');
  assert.equal(outcomeForStatus(401), 'error');
});

test('isMissingSchemaError: only the four not-found codes', () => {
  for (const code of ['PGRST202', 'PGRST205', '42883', '42P01']) assert.equal(isMissingSchemaError({ code }), true, code);
  for (const code of ['42501', 'PGRST301', undefined]) assert.equal(isMissingSchemaError({ code }), false, String(code));
  assert.equal(isMissingSchemaError(null), false);
});
