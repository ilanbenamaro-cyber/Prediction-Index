// test/scan-projection-equivalence.test.js — the scan's light current-table read (audit BE P0-3) writes EXACTLY what
// the old full read wrote. Old code = test/fixtures/legacy/signal-log-store.legacy.mjs (verbatim origin/main), new =
// lib/signal-log-store.mjs; both run over the same fake PostgREST tables, many scan rounds, edges and calibration.
// Also pins the projections: the new reads never select a whole payload/logged column except the targeted .in() fetch.
// Since 0028 (close grace) the new store runs here WITHOUT the grace columns (missingColumns): that degraded mode must
// stay byte-identical to the legacy writer (grace 0); the grace behaviour itself is test/scan-close-grace.test.js.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb, wholeColumns, pathKeys } from './helpers/fake-postgrest.mjs';
import { makeSignalLogStore as legacyStore } from './fixtures/legacy/signal-log-store.legacy.mjs';
import { makeSignalLogStore, LOGGED_DIFF_FIELDS } from '../lib/signal-log-store.mjs';

const NO_GRACE = (table) => ({ missingColumns: { [table]: ['absent_scans', 'gaps'] } });
const quiet = () => {};
import { diffEdges } from '../lib/edges-diff.mjs';
import { diffCalibration } from '../lib/scan-run.mjs';
import { readCurrent as edgesReadCurrent } from '../lib/edges-store.mjs';
import { readCalCurrent } from '../lib/calibration-store.mjs';

const EDGE_CFG = {
  current: 'edges_current',
  events: 'edge_events',
  anchors: 'edge_anchors',
  idCol: 'edge_id',
  payloadCol: 'edge',
  loggedCol: 'logged_edge',
  label: 'edges-store',
  anchorRow: (edge) => ({ per_share_cost: edge.perShareCost, shares: edge.shares }),
};
const CAL_CFG = {
  current: 'calibration_current',
  events: 'calibration_events',
  anchors: 'calibration_anchors',
  idCol: 'signal_id',
  payloadCol: 'signal',
  loggedCol: 'logged_signal',
  label: 'calibration-store',
  anchorRow: (s) => ({ per_share_cost: s.perShareCost, shares: s.shares, bins_version: s.binsVersion }),
  eventExtra: (kind, s, ctx) => (kind === 'closed' ? { reason: ctx.closeReasons?.get(s.id) ?? null } : {}),
};

// deterministic PRNG (mulberry32)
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

function edgePayload(id, R, iso) {
  const shares = r6(5 + R() * 200);
  const nps = r6(R() * 0.05 - 0.005);
  const legs = [0, 1].map((i) => ({ marketId: `m${id}${i}`, side: i ? 'NO' : 'YES', token: `t${id}${i}`, question: `Q ${id} ${i}` }));
  const booksUsed = legs.map(() => [{ price: r6(0.3 + R() * 0.4), size: r6(10 + R() * 90) }]);
  return {
    id,
    family: 'threshold',
    eventId: `ev${id}`,
    eventSlug: `slug-${id}`,
    legs,
    payout: 1,
    maxLevels: 3,
    shares,
    perShareCost: r6(0.9 + R() * 0.09),
    gross: r6(shares * 0.06),
    net: r6(shares * nps),
    netPerShare: nps,
    annualized: null,
    daysToResolution: r6(R() * 90),
    minOrderShares: 5,
    tradable: R() > 0.3,
    reason: null,
    booksSha256: `sha-${id}-${R().toString(36).slice(2, 8)}`,
    booksUsed,
    computedAt: iso,
  };
}
function calPayload(id, R, iso, binsVersion) {
  const shares = r6(5 + R() * 300);
  const ev = r6(R() * 0.04);
  const binKey = `politics|${Math.floor(R() * 4)}|H1`;
  return {
    id,
    kind: 'calibration',
    marketId: `cm${id}`,
    eventId: null,
    question: `Will ${id}?`,
    side: R() > 0.5 ? 'YES' : 'NO',
    token: `ct${id}`,
    category: 'politics',
    band: 3,
    horizon: 'H1',
    binKey,
    binsVersion,
    bin: { n: 40, k: 10, rate: 0.25, lo: 0.1, hi: 0.4, meanPrice: 0.3, direction: 'over' },
    ask: r6(0.2 + R() * 0.5),
    impliedYes: 0.3,
    shares,
    perShareCost: r6(0.2 + R() * 0.5),
    perShareFee: 0,
    evPerShare: ev,
    netPerShare: ev,
    edgeAtBound: 0.01,
    daysToEnd: 20,
    endDate: '2027-02-01T00:00:00.000Z',
    minOrderShares: 5,
    tradable: R() > 0.3,
    reason: null,
    feeInfo: null,
    booksSha256: `csha-${id}-${R().toString(36).slice(2, 8)}`,
    booksUsed: [[{ price: 0.3, size: shares }]],
    computedAt: iso,
  };
}

/** Next scan's set: drop some ids, add some, keep the rest (unchanged, small drift, or a big move). */
function nextSet(prevNext, pool, R, mk) {
  const next = new Map();
  for (const id of pool) {
    const had = prevNext.get(id);
    const roll = R();
    if (had && roll < 0.12) continue; // closes
    if (!had && roll < 0.55) continue; // stays absent
    if (had && roll < 0.55) {
      next.set(id, { ...had, computedAt: mk(id).computedAt });
      continue;
    } // unchanged numbers
    if (had && roll < 0.75) {
      const s = r6(had.shares * (1 + (R() - 0.5) * 0.3));
      next.set(id, { ...mk(id), shares: s, netPerShare: had.netPerShare, net: had.net, tradable: had.tradable, evPerShare: had.evPerShare });
      continue;
    }
    next.set(id, mk(id));
  }
  return next;
}

async function runRounds({ cfg, kind, rounds, seed, seedRows = [] }) {
  const R = rng(seed);
  const t0 = Date.parse('2026-12-18T00:00:00Z');
  mock.timers.enable({ apis: ['Date'], now: t0 });
  try {
    const A = fakeDb({ [cfg.current]: seedRows, [cfg.events]: [], [cfg.anchors]: [] });
    const B = fakeDb({ [cfg.current]: seedRows, [cfg.events]: [], [cfg.anchors]: [] }, NO_GRACE(cfg.current));
    const oldS = legacyStore({ client: A, ...cfg });
    const newS = makeSignalLogStore({ client: B, ...cfg, log: quiet });
    const pool = Array.from({ length: 40 }, (_, i) => hex(0xabc000 + i));
    let next = new Map(seedRows.map((r) => [r.id, r[cfg.payloadCol]]));
    const totals = { opened: 0, resized: 0, closed: 0, oldBytes: 0, newBytes: 0 };
    for (let round = 0; round < rounds; round++) {
      mock.timers.setTime(t0 + round * 60_000);
      const iso = new Date().toISOString();
      const binsVersion = round < rounds / 2 ? 'bv1' : 'bv2'; // a bins-version change mid-run (forced resize)
      const mkP = (id) => (kind === 'edge' ? edgePayload(id, R, iso) : calPayload(id, R, iso, binsVersion));
      next = nextSet(next, pool, R, mkP);
      const liveBins = { 'politics|0|H1': {}, 'politics|2|H1': {} };
      const nA0 = A.log.length,
        nB0 = B.log.length;

      const prevA = await oldS.readCurrent();
      prevA.graceColumns = false; // the legacy store predates 0028
      const prevB = await newS.readCurrent();
      assert.equal(prevB.graceColumns, false);
      const dA = kind === 'edge' ? { diff: diffEdges(prevA, next) } : diffCalibration(prevA, next, liveBins);
      const dB = kind === 'edge' ? { diff: diffEdges(prevB, next) } : diffCalibration(prevB, next, liveBins);
      // the diff decisions are identical: same ids opened / resized / closed, same close reasons
      for (const k of ['opened', 'resized', 'closed']) {
        assert.deepEqual(
          dB.diff[k].map((e) => e.id),
          dA.diff[k].map((e) => e.id),
          `round ${round} ${k}`,
        );
        totals[k] += dA.diff[k].length;
      }
      assert.deepEqual(dB.diff.opened, dA.diff.opened);
      assert.deepEqual(dB.diff.resized, dA.diff.resized);
      if (dA.closeReasons) assert.deepEqual([...dB.closeReasons], [...dA.closeReasons], `round ${round} closeReasons`);

      await oldS.writeScan({ next, diff: dA.diff, closeReasons: dA.closeReasons });
      await newS.writeScan({ next, diff: dB.diff, prev: prevB, closeReasons: dB.closeReasons });
      // byte-identical tables after every round (events incl. closed payloads + books, anchors, current rows)
      assert.equal(JSON.stringify(B.T), JSON.stringify(A.T), `round ${round}: tables diverged`);
      totals.oldBytes += A.log.slice(nA0).reduce((n, l) => n + l.bytes, 0);
      totals.newBytes += B.log.slice(nB0).reduce((n, l) => n + l.bytes, 0);
    }
    return { totals, A, B };
  } finally {
    mock.timers.reset();
  }
}

test('edges: 30 scan rounds, old full read vs new light read -> byte-identical tables and diffs', async () => {
  const { totals } = await runRounds({ cfg: EDGE_CFG, kind: 'edge', rounds: 30, seed: 7 });
  assert.ok(totals.opened > 10 && totals.resized > 5 && totals.closed > 5, JSON.stringify(totals)); // the scenario exercises all three
  assert.ok(totals.newBytes < totals.oldBytes, JSON.stringify(totals));
});

test('calibration: 30 rounds with a bins-version change and close reasons -> byte-identical', async () => {
  const { totals } = await runRounds({ cfg: CAL_CFG, kind: 'cal', rounds: 30, seed: 11 });
  assert.ok(totals.opened > 10 && totals.resized > 5 && totals.closed > 5, JSON.stringify(totals));
  assert.ok(totals.newBytes < totals.oldBytes, JSON.stringify(totals));
});

test('a stored baseline missing diff fields (older payload shape) diffs the same as before', async () => {
  // logged lacks netPerShare / tradable / net: the old read saw undefined (dNet = NaN -> no resize); the light read
  // must see undefined too, never null (null would make dNet = |next.netPerShare| and force a resize)
  const iso = '2026-12-17T00:00:00.000Z';
  const p = edgePayload(hex(0xabc001), rng(3), iso);
  const { netPerShare, tradable, net, ...oldShape } = p;
  void netPerShare;
  void tradable;
  void net;
  const seed = { edges_current: [{ id: p.id, edge: p, logged_edge: oldShape, first_seen_at: iso, updated_at: iso }] };
  const next = new Map([[p.id, { ...p, netPerShare: 0.03, tradable: false }]]);
  const dOld = diffEdges(await legacyStore({ client: fakeDb(seed), ...EDGE_CFG }).readCurrent(), next);
  const dNew = diffEdges(await makeSignalLogStore({ client: fakeDb(seed, NO_GRACE('edges_current')), ...EDGE_CFG, log: quiet }).readCurrent(), next);
  assert.equal(dOld.resized.length, 0);
  assert.deepEqual(dNew, dOld);
  // and the same over scan rounds starting from that row
  await runRounds({ cfg: EDGE_CFG, kind: 'edge', rounds: 6, seed: 5, seedRows: seed.edges_current });
});

test('projection pin: readCurrent reads id, first_seen_at + logged diff fields only; whole logged only via .in(id) <= 200', async () => {
  const { B } = await runRounds({ cfg: CAL_CFG, kind: 'cal', rounds: 12, seed: 13 });
  const selects = B.log.filter((l) => l.t === 'calibration_current' && l.op === 'select');
  const light = selects.filter((l) => !l.desc.some((d) => d[0] === 'in'));
  const targeted = selects.filter((l) => l.desc.some((d) => d[0] === 'in'));
  assert.ok(light.length >= 12 && targeted.length > 0);
  for (const l of light) {
    // the first attempt also names 0028's grace columns (refused here: missingColumns), the retry does not
    assert.deepEqual(
      wholeColumns(l.cols).filter((c) => c !== 'absent_scans' && c !== 'gaps'),
      ['id', 'first_seen_at'],
      l.cols,
    );
    assert.deepEqual(pathKeys(l.cols, 'logged_signal').sort(), [...LOGGED_DIFF_FIELDS].sort());
    assert.deepEqual(pathKeys(l.cols, 'signal'), []);
    assert.doesNotMatch(l.cols, /booksUsed|books\b/);
  }
  for (const l of targeted) {
    assert.deepEqual(wholeColumns(l.cols), ['id', 'logged_signal'], l.cols);
    const ids = l.desc.find((d) => d[0] === 'in')[2];
    assert.ok(ids.length > 0 && ids.length <= 200);
  }
  // the old "re-read everything" select is gone: no unfiltered select of a whole payload column
  for (const l of selects) assert.ok(!wholeColumns(l.cols).includes('signal'), l.cols);
});

test('LOGGED_DIFF_FIELDS covers every logged field the diff reads (isResized, isCounted, diffCalibration)', () => {
  // a Proxy records every property the diff code reads off prev.logged
  const read = new Set();
  const spy = (o) =>
    new Proxy(o, {
      get: (t, k) => {
        if (typeof k === 'string') read.add(k);
        return t[k];
      },
    });
  const base = { id: 'x', shares: 10, netPerShare: 0.01, tradable: true, net: 5, kind: 'calibration', evPerShare: 0.2, binsVersion: 'a', binKey: 'k' };
  const prev = new Map([
    ['x', { logged: spy({ ...base }) }],
    ['y', { logged: spy({ ...base, id: 'y', tradable: false }) }],
    ['z', { logged: spy({ ...base, id: 'z' }) }],
  ]);
  const next = new Map([
    ['x', { ...base, shares: 10.1, binsVersion: 'b' }],
    ['y', { ...base, id: 'y', shares: 10 }],
  ]);
  diffCalibration(prev, next, { k: {} });
  diffEdges(
    new Map([['e', { logged: spy({ id: 'e', shares: 1, netPerShare: 0, tradable: false, net: 0 }) }]]),
    new Map([['e', { id: 'e', shares: 1, netPerShare: 0, tradable: true, net: 5 }]]),
  );
  for (const k of read) assert.ok(LOGGED_DIFF_FIELDS.includes(k), `diff reads logged.${k}, not in LOGGED_DIFF_FIELDS`);
});

test('store wrappers: edges readCurrent / readCalCurrent return { logged, firstSeenAt } from the light select', async () => {
  const c = fakeDb({
    edges_current: [
      {
        id: 'a',
        edge: { id: 'a', shares: 9, booksUsed: [[1]] },
        logged_edge: { id: 'a', shares: 8, netPerShare: 0.01, booksUsed: [[1]] },
        first_seen_at: 't0',
        updated_at: 't1',
      },
    ],
    calibration_current: [
      { id: 's', signal: { id: 's' }, logged_signal: { id: 's', binsVersion: 'bv1', binKey: 'k', shares: 3 }, first_seen_at: 't2', updated_at: 't3' },
    ],
  });
  assert.deepEqual(
    [...(await edgesReadCurrent(c))],
    [['a', { logged: { id: 'a', shares: 8, netPerShare: 0.01 }, firstSeenAt: 't0', absentScans: 0, gaps: 0 }]],
  );
  assert.deepEqual(
    [...(await readCalCurrent(c))],
    [['s', { logged: { id: 's', binsVersion: 'bv1', binKey: 'k', shares: 3 }, firstSeenAt: 't2', absentScans: 0, gaps: 0 }]],
  );
});

test('a closed id that vanished from the current table mid-scan throws BEFORE any write', async () => {
  const iso = '2026-12-17T00:00:00.000Z';
  const p = edgePayload(hex(0xabc002), rng(9), iso);
  const c = fakeDb({ edges_current: [{ id: p.id, edge: p, logged_edge: p, first_seen_at: iso, updated_at: iso }], edge_events: [], edge_anchors: [] });
  const s = makeSignalLogStore({ client: c, ...EDGE_CFG });
  const prev = await s.readCurrent();
  const diff = diffEdges(prev, new Map());
  c.T.edges_current = []; // another writer deleted it
  await assert.rejects(s.writeScan({ next: new Map(), diff, prev }), /closed id\(s\) left edges_current/);
  assert.equal(c.T.edge_events.length, 0);
});
