// test/log-scan-rpc.test.js — PR 2.2 (migration 0029): the scan writes through ONE log_scan transaction.
//  - buildLogScanArgs (the JS half of the RPC) is pinned;
//  - over many scan rounds the RPC path (fake PostgREST + test/helpers/fake-log-scan.mjs, the SQL's twin) leaves the
//    SAME table state as the JS writer, for edges and calibration, with the close grace on; and it re-reads nothing;
//  - a failing late statement leaves no partial rows; missing RPC / missing 0028 / oversize -> the JS writer, loudly;
//  - lib/flags.mjs: committed defaults, env override, never required;
//  - the 0029 SQL keeps its privilege and append-only promises (static guards).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeDb } from './helpers/fake-postgrest.mjs';
import { fakeLogScan } from './helpers/fake-log-scan.mjs';
import { makeSignalLogStore, buildLogScanArgs, LOG_SCAN_RPC, LOG_SCAN_MAX_BYTES, PARTIAL } from '../lib/signal-log-store.mjs';
import { diffEdges } from '../lib/edges-diff.mjs';
import { diffCalibration, graceFor } from '../lib/scan-run.mjs';
import { readFlags, FLAG_DEFAULTS, flags } from '../lib/flags.mjs';

const EDGE_CFG = {
  current: 'edges_current',
  events: 'edge_events',
  anchors: 'edge_anchors',
  idCol: 'edge_id',
  payloadCol: 'edge',
  loggedCol: 'logged_edge',
  label: 'edges-store',
  rpcKind: 'edge',
  anchorRow: (e) => ({ per_share_cost: e.perShareCost, shares: e.shares }),
};
const CAL_CFG = {
  current: 'calibration_current',
  events: 'calibration_events',
  anchors: 'calibration_anchors',
  idCol: 'signal_id',
  payloadCol: 'signal',
  loggedCol: 'logged_signal',
  label: 'calibration-store',
  rpcKind: 'calibration',
  anchorRow: (s) => ({ per_share_cost: s.perShareCost, shares: s.shares, bins_version: s.binsVersion }),
  eventExtra: (kind, s, ctx) => (kind === 'closed' ? { reason: ctx.closeReasons?.get(s.id) ?? null } : {}),
};
const RPCS = { [LOG_SCAN_RPC]: fakeLogScan };
const T0 = Date.parse('2026-12-18T00:00:00Z');
const quiet = () => {};

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const hex = (n) => n.toString(16).padStart(16, '0');
const edgeP = (id, R, iso) => ({
  id,
  family: 'threshold',
  shares: r6(5 + R() * 200),
  perShareCost: r6(0.9 + R() * 0.09),
  netPerShare: r6(R() * 0.05 - 0.005),
  net: r6(R() * 8 - 1),
  tradable: R() > 0.3,
  booksSha256: `sha-${id}-${R().toString(36).slice(2, 8)}`,
  booksUsed: [[{ price: r6(0.3 + R() * 0.4), size: 10 }]],
  computedAt: iso,
});
const calP = (id, R, iso, binsVersion) => ({
  id,
  kind: 'calibration',
  binKey: `politics|${Math.floor(R() * 4)}|H1`,
  binsVersion,
  shares: r6(5 + R() * 300),
  perShareCost: r6(0.2 + R() * 0.5),
  evPerShare: r6(R() * 0.04),
  netPerShare: r6(R() * 0.04),
  tradable: R() > 0.3,
  booksSha256: `c-${id}-${R().toString(36).slice(2, 8)}`,
  booksUsed: [[{ price: 0.3, size: 5 }]],
  computedAt: iso,
});

/** Canonical table state: rows sorted by key, object keys sorted, SQL NULL == absent key (the JS writer omits
 *  calibration_events.reason on opened/resized rows; Postgres stores NULL either way). */
function canon(T) {
  const norm = (v) => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) if (v[k] !== null && v[k] !== undefined) o[k] = norm(v[k]);
      return o;
    }
    return v;
  };
  const keyOf = (r) => String(r.seq ?? r.id ?? r.edge_id ?? r.signal_id);
  const out = {};
  for (const t of Object.keys(T).sort()) out[t] = [...T[t]].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0)).map(norm);
  return JSON.stringify(out);
}

async function rounds({ cfg, kind, n, seed }) {
  const R = rng(seed);
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const seedT = { [cfg.current]: [], [cfg.events]: [], [cfg.anchors]: [] };
    const A = fakeDb(seedT);
    const B = fakeDb(seedT, { rpcs: RPCS });
    const js = makeSignalLogStore({ client: A, ...cfg, scanRpc: false, log: quiet });
    const rpc = makeSignalLogStore({ client: B, ...cfg, scanRpc: true, log: quiet });
    const pool = Array.from({ length: 30 }, (_, i) => hex(0xfe000 + i));
    let present = new Map();
    const tot = { opened: 0, resized: 0, closed: 0, absent: 0, returned: 0, rpcCalls: 0, writeReadsB: 0, writeReadsA: 0 };
    for (let round = 0; round < n; round++) {
      mock.timers.setTime(T0 + round * 60_000);
      const iso = new Date().toISOString();
      const bv = round < n / 2 ? 'bv1' : 'bv2';
      const next = new Map();
      for (const id of pool) {
        const had = present.get(id);
        const roll = R();
        if (had && roll < 0.2) continue; // missing this scan (flicker or close)
        if (!had && roll < 0.6) continue;
        if (had && roll < 0.6) {
          next.set(id, { ...had, computedAt: iso });
          continue;
        }
        next.set(id, kind === 'edge' ? edgeP(id, R, iso) : calP(id, R, iso, bv));
      }
      present = next;
      const prevA = await js.readCurrent();
      const prevB = await rpc.readCurrent();
      const mk = (prev) =>
        kind === 'edge' ? { diff: diffEdges(prev, next, { grace: graceFor(prev) }) } : diffCalibration(prev, next, { 'politics|0|H1': {} });
      const dA = mk(prevA),
        dB = mk(prevB);
      assert.deepEqual(
        dB.diff.opened.map((e) => e.id),
        dA.diff.opened.map((e) => e.id),
      );
      for (const k of ['opened', 'resized', 'closed']) tot[k] += dA.diff[k].length;
      tot.absent += dA.diff.absent.size;
      tot.returned += dA.diff.returned.size;
      const nA = A.log.length,
        nB = B.log.length;
      const wA = await js.writeScan({ next, diff: dA.diff, prev: prevA, closeReasons: dA.closeReasons });
      const wB = await rpc.writeScan({ next, diff: dB.diff, prev: prevB, closeReasons: dB.closeReasons });
      assert.equal(wA.via, 'js');
      assert.equal(wB.via, 'rpc');
      tot.rpcCalls += B.log.slice(nB).filter((l) => l.op === 'rpc').length;
      tot.writeReadsA += A.log
        .slice(nA)
        .filter((l) => l.op === 'select')
        .reduce((s, l) => s + l.bytes, 0);
      tot.writeReadsB += B.log.slice(nB).filter((l) => l.op === 'select').length;
      assert.equal(canon(B.T), canon(A.T), `round ${round}: RPC and JS table states differ`);
    }
    return { tot, A, B };
  } finally {
    mock.timers.reset();
  }
}

test('edges: 40 rounds with the close grace — log_scan leaves the same tables as the JS writer, one request, no re-read', async () => {
  const { tot } = await rounds({ cfg: EDGE_CFG, kind: 'edge', n: 40, seed: 21 });
  assert.ok(tot.opened > 10 && tot.resized > 5 && tot.closed > 3 && tot.absent > 5 && tot.returned > 3, JSON.stringify(tot));
  assert.equal(tot.rpcCalls, 40);
  assert.equal(tot.writeReadsB, 0, 'the RPC path reads nothing back (writeScanReread = 0)');
  assert.ok(tot.writeReadsA > 0, 'the JS writer re-reads logged states');
});

test('calibration: 40 rounds incl. a bins-version change and close reasons — same tables', async () => {
  const { tot, B } = await rounds({ cfg: CAL_CFG, kind: 'cal', n: 40, seed: 33 });
  assert.ok(tot.opened > 10 && tot.resized > 5 && tot.closed > 3 && tot.absent > 5, JSON.stringify(tot));
  assert.ok(
    B.T.calibration_events.some((e) => e.kind === 'closed' && e.reason),
    'close reasons written',
  );
  assert.ok(B.T.calibration_anchors.every((a) => a.bins_version));
});

test('buildLogScanArgs: ids only for the diff, full payloads once in p_next, closed reasons for calibration, order kept', () => {
  const a = { id: 'a', booksUsed: [[1]] },
    b = { id: 'b', booksUsed: [[2]] };
  const partial = Object.defineProperty({ id: 'c', shares: 3 }, PARTIAL, { value: true });
  const diff = { opened: [b], resized: [a], closed: [partial], absent: new Map([['d', 2]]), returned: new Set(['a']) };
  const next = new Map([
    ['a', a],
    ['b', b],
  ]);
  assert.deepEqual(buildLogScanArgs({ kind: 'edge', next, diff, at: '2026-12-18T00:00:00.000Z' }), {
    p_kind: 'edge',
    p_next: [
      { id: 'a', payload: a },
      { id: 'b', payload: b },
    ],
    p_diff: { at: '2026-12-18T00:00:00.000Z', opened: ['b'], resized: ['a'], closed: [{ id: 'c' }], absent: [{ id: 'd', n: 2 }], returned: ['a'] },
  });
  const cal = buildLogScanArgs({ kind: 'calibration', next, diff, at: 'x', closeReasons: new Map([['c', 'bin_not_live']]) });
  assert.deepEqual(cal.p_diff.closed, [{ id: 'c', reason: 'bin_not_live' }]);
  assert.deepEqual(buildLogScanArgs({ kind: 'calibration', next: new Map(), diff: { opened: [], resized: [], closed: [{ id: 'z' }] }, at: 'x' }).p_diff, {
    at: 'x',
    opened: [],
    resized: [],
    closed: [{ id: 'z', reason: null }],
    absent: [],
    returned: [],
  });
  assert.throws(() => buildLogScanArgs({ kind: 'nope', next, diff, at: 'x' }), /unknown kind/);
});

/** A store with one current row 'a' (logged books) and the RPC available. */
function oneRow(extra = {}) {
  const row = {
    id: 'a',
    edge: { id: 'a', shares: 5, booksUsed: [[1]] },
    logged_edge: { id: 'a', shares: 5, booksUsed: [[1]] },
    first_seen_at: 't0',
    updated_at: 't0',
    absent_scans: 0,
    gaps: 0,
  };
  return fakeDb({ edges_current: [row], edge_events: [], edge_anchors: [] }, { rpcs: RPCS, ...extra });
}

test("atomicity: a late statement failing (absent n = -1 violates 0028's check) leaves no partial rows", async () => {
  const db = oneRow();
  const before = canon(db.T);
  const z = { id: 'z', shares: 2, perShareCost: 0.9, booksUsed: [[9]] };
  const { error } = await db.rpc(LOG_SCAN_RPC, {
    p_kind: 'edge',
    p_next: [{ id: 'z', payload: z }],
    p_diff: { at: '2026-12-18T00:00:00Z', opened: ['z'], resized: [], closed: [], absent: [{ id: 'a', n: -1 }], returned: [] },
  });
  assert.equal(error.code, '23514');
  assert.equal(canon(db.T), before, 'no event, no anchor, no upsert survived');
  // and through the store: the scan fails loudly, nothing written
  const s = makeSignalLogStore({ client: db, ...EDGE_CFG, scanRpc: true, log: quiet });
  const prev = await s.readCurrent();
  await assert.rejects(
    s.writeScan({ next: new Map([['z', z]]), diff: { opened: [z], resized: [], closed: [], absent: new Map([['a', -1]]), returned: new Set() }, prev }),
    /log_scan: .*check constraint/,
  );
  assert.equal(canon(db.T), before);
});

test('RPC missing (0029 not applied): SCAN RPC MISSING logged, the JS writer runs', async () => {
  const db = oneRow({ rpcs: {} });
  const logs = [];
  const s = makeSignalLogStore({ client: db, ...EDGE_CFG, scanRpc: true, log: (m) => logs.push(m) });
  const prev = await s.readCurrent();
  const w = await s.writeScan({
    next: new Map([['a', { id: 'a', shares: 5, booksUsed: [[1]] }]]),
    diff: diffEdges(prev, new Map([['a', { id: 'a', shares: 5, booksUsed: [[1]] }]]), { grace: 2 }),
    prev,
  });
  assert.deepEqual([w.via, w.fallback], ['js', 'rpc_missing']);
  assert.match(logs.join('\n'), /SCAN RPC MISSING: log_scan \(PGRST202\) — apply migration 0029; using the JS writer/);
});

test('any other RPC error throws and nothing is written by the JS writer either', async () => {
  const db = oneRow({ hooks: { [`rpc:${LOG_SCAN_RPC}`]: () => ({ code: '57014', message: 'canceling statement due to statement timeout' }) } });
  const before = canon(db.T);
  const s = makeSignalLogStore({ client: db, ...EDGE_CFG, scanRpc: true, log: quiet });
  const prev = await s.readCurrent();
  await assert.rejects(s.writeScan({ next: new Map(), diff: diffEdges(prev, new Map(), { grace: 0 }), prev }), /edges-store log_scan: canceling statement/);
  assert.equal(canon(db.T), before);
});

test('no 0028 columns -> JS writer (log SCAN RPC SKIPPED); oversize body -> JS writer; flag off -> JS writer', async () => {
  const pre = fakeDb({ edges_current: [], edge_events: [], edge_anchors: [] }, { rpcs: RPCS, missingColumns: { edges_current: ['absent_scans', 'gaps'] } });
  const logs = [];
  const s = makeSignalLogStore({ client: pre, ...EDGE_CFG, scanRpc: true, log: (m) => logs.push(m) });
  const e = { id: 'e', shares: 1, perShareCost: 1, booksUsed: [[1]] };
  const prev = await s.readCurrent();
  assert.deepEqual(await s.writeScan({ next: new Map([['e', e]]), diff: diffEdges(prev, new Map([['e', e]])), prev }), { via: 'js', fallback: 'no_0028' });
  assert.ok(logs.some((m) => /SCAN RPC SKIPPED: edges_current has no absent_scans column/.test(m)));

  const big = { id: 'b', shares: 1, perShareCost: 1, booksUsed: [[{ pad: 'x'.repeat(LOG_SCAN_MAX_BYTES) }]] };
  const db = oneRow();
  const logs2 = [];
  const s2 = makeSignalLogStore({ client: db, ...EDGE_CFG, scanRpc: true, log: (m) => logs2.push(m) });
  const p2 = await s2.readCurrent();
  const w2 = await s2.writeScan({
    next: new Map([
      ['a', { id: 'a', shares: 5, booksUsed: [[1]] }],
      ['b', big],
    ]),
    diff: diffEdges(
      p2,
      new Map([
        ['a', { id: 'a', shares: 5, booksUsed: [[1]] }],
        ['b', big],
      ]),
      { grace: 2 },
    ),
    prev: p2,
  });
  assert.deepEqual([w2.via, w2.fallback], ['js', 'too_large']);
  assert.ok(!db.log.some((l) => l.op === 'rpc'));
  assert.ok(logs2.some((m) => /SCAN RPC SKIPPED: edges-store log_scan body \d+ bytes > 4194304/.test(m)));

  const off = oneRow();
  const s3 = makeSignalLogStore({ client: off, ...EDGE_CFG, scanRpc: false, log: quiet });
  const p3 = await s3.readCurrent();
  assert.equal((await s3.writeScan({ next: new Map(), diff: diffEdges(p3, new Map(), { grace: 2 }), prev: p3 })).via, 'js');
  assert.ok(!off.log.some((l) => l.op === 'rpc'));
});

test('the RPC path checks opened books before calling; the SQL twin refuses book-less closed and vanished closed ids', async () => {
  const db = oneRow();
  const s = makeSignalLogStore({ client: db, ...EDGE_CFG, scanRpc: true, log: quiet });
  const prev = await s.readCurrent();
  await assert.rejects(
    s.writeScan({
      next: new Map([['n', { id: 'n' }]]),
      diff: { opened: [{ id: 'n' }], resized: [], closed: [], absent: new Map(), returned: new Set() },
      prev,
    }),
    /opened event for n has no books/,
  );
  assert.ok(!db.log.some((l) => l.op === 'rpc'));
  const r = await db.rpc(LOG_SCAN_RPC, { p_kind: 'edge', p_next: [], p_diff: { at: '2026-12-18T00:00:00Z', closed: [{ id: 'gone' }] } });
  assert.equal(r.error.code, 'P0002');
  db.T.edges_current[0].logged_edge = { id: 'a' };
  const r2 = await db.rpc(LOG_SCAN_RPC, { p_kind: 'edge', p_next: [], p_diff: { at: '2026-12-18T00:00:00Z', closed: [{ id: 'a' }] } });
  assert.match(r2.error.message, /closed event for a has no books/);
});

test('flags: committed defaults, env override (on/off words), junk keeps the default loudly, never required', () => {
  assert.deepEqual(FLAG_DEFAULTS, { scanRpc: true, resizeCooldownMin: 60, alerts: true, publicTrackRecord: false });
  assert.equal(readFlags({}).scanRpc, true);
  assert.equal(readFlags({ FLAG_SCAN_RPC: 'off' }).scanRpc, false);
  assert.equal(readFlags({ FLAG_SCAN_RPC: '0' }).scanRpc, false);
  assert.equal(readFlags({ FLAG_SCAN_RPC: 'TRUE' }).scanRpc, true);
  const w = [];
  assert.equal(readFlags({ FLAG_SCAN_RPC: 'maybe' }, (m) => w.push(m)).scanRpc, true);
  assert.match(w[0], /FLAG_SCAN_RPC="maybe" is not on\/off/);
  assert.equal(typeof flags.scanRpc, 'boolean');
  assert.ok(Object.isFrozen(readFlags({})));
});

// ── 0029 static guards ──
const sql = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
    .replace(/--.*$/gm, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
const UP = 'supabase/migrations/0029_log_scan_rpc.sql';

test('0029: plpgsql, security invoker, empty search_path, service_role execute only, notify pgrst', () => {
  const up = sql(UP);
  assert.match(
    up,
    /create or replace function public\.log_scan\(p_kind text, p_next jsonb, p_diff jsonb\) returns jsonb language plpgsql volatile security invoker set search_path = ''/,
  );
  assert.doesNotMatch(up, /security definer/);
  assert.match(up, /revoke execute on function public\.log_scan\(text, jsonb, jsonb\) from public, anon, authenticated;/);
  assert.match(up, /grant execute on function public\.log_scan\(text, jsonb, jsonb\) to service_role;/);
  assert.doesNotMatch(up, /grant [^;]* to (public|anon|authenticated)/);
  assert.match(up, /notify pgrst, 'reload schema';/);
  assert.doesNotMatch(up, /create table|create view|alter table/); // no new relation, verify-grants unchanged
});

test('0029 never updates or deletes the append-only logs / anchors (0019 / 0020 REVOKEs hold for the invoker)', () => {
  const up = sql(UP);
  for (const t of ['edge_events', 'calibration_events', 'edge_anchors', 'calibration_anchors']) {
    assert.doesNotMatch(up, new RegExp(`(update|delete from|truncate)( table)? public\\.${t}\\b`), t);
  }
  // anchors: insert-once
  assert.match(up, /on conflict \(edge_id\) do nothing;/);
  assert.match(up, /on conflict \(signal_id\) do nothing;/);
  // every write a step of one function body: events -> anchors -> current upsert -> absent -> delete, per kind
  for (const [ev, an, cur] of [
    ['edge_events', 'edge_anchors', 'edges_current'],
    ['calibration_events', 'calibration_anchors', 'calibration_current'],
  ]) {
    const i = [
      up.indexOf(`insert into public.${ev}`),
      up.indexOf(`insert into public.${an}`),
      up.indexOf(`insert into public.${cur} as c`),
      up.indexOf(`update public.${cur} c set absent_scans`),
      up.indexOf(`delete from public.${cur} c`),
    ];
    assert.ok(i.every((x) => x > 0) && i.every((x, j) => j === 0 || x > i[j - 1]), `${ev}: ${i}`);
  }
  const down = sql('supabase/migrations/0029_log_scan_rpc_down.sql');
  assert.match(down, /drop function if exists public\.log_scan\(text, jsonb, jsonb\);/);
});
