// test/scan-close-grace.test.js — plan ruling R2 (migration 0028): every close-grace transition, on the real store
// (lib/signal-log-store.mjs) over the fake PostgREST, plus the diff, scan-run and calibration (50% resize) rules.
// present -> absent x1, x2 (row kept, absent_scans 1, 2, nothing logged) -> x3 (closed, row gone);
// absent -> present (no opened, gaps + 1, absent_scans 0, first_seen_at and anchor kept); 0028 missing -> old rules.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './helpers/fake-postgrest.mjs';
import { makeSignalLogStore } from '../lib/signal-log-store.mjs';
import { diffEdges, CLOSE_GRACE, CAL_RESIZE_FRAC, RESIZE_FRAC } from '../lib/edges-diff.mjs';
import { diffCalibration, graceFor, runScan } from '../lib/scan-run.mjs';
import { qualifyingEvent } from '../core/record/score.js';

const CFG = {
  current: 'edges_current',
  events: 'edge_events',
  anchors: 'edge_anchors',
  idCol: 'edge_id',
  payloadCol: 'edge',
  loggedCol: 'logged_edge',
  label: 'edges-store',
  anchorRow: (e) => ({ per_share_cost: e.perShareCost, shares: e.shares }),
};
const T0 = Date.parse('2026-12-18T00:00:00Z');
const edge = (id, o = {}) => ({
  id,
  shares: 100,
  perShareCost: 0.9,
  netPerShare: 0.02,
  net: 2,
  tradable: true,
  booksSha256: `h-${id}`,
  booksUsed: [[{ price: 0.45, size: 100 }]],
  ...o,
});

function harness({ noGrace = false } = {}) {
  const logs = [];
  const db = fakeDb({ edges_current: [], edge_events: [], edge_anchors: [] }, noGrace ? { missingColumns: { edges_current: ['absent_scans', 'gaps'] } } : {});
  const store = makeSignalLogStore({ client: db, ...CFG, log: (m) => logs.push(m) });
  let round = 0;
  /** One scan with this next set; returns the diff. */
  async function scan(...edges) {
    mock.timers.setTime(T0 + round++ * 60_000);
    const next = new Map(edges.map((e) => [e.id, e]));
    const prev = await store.readCurrent();
    const diff = diffEdges(prev, next, { grace: graceFor(prev) });
    await store.writeScan({ next, diff, prev });
    return diff;
  }
  const row = (id) => db.T.edges_current.find((r) => r.id === id);
  const kinds = (id) => db.T.edge_events.filter((e) => e.edge_id === id).map((e) => e.kind);
  return { db, store, scan, row, kinds, logs };
}

test('present -> absent x1 -> x2: row kept with absent_scans 1, 2; payload, logged, updated_at untouched; nothing logged', async () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const h = harness();
    await h.scan(edge('a'));
    const before = structuredClone(h.row('a'));
    assert.equal(before.absent_scans, 0);
    assert.equal(before.gaps, 0);
    const d1 = await h.scan();
    assert.deepEqual([...d1.absent], [['a', 1]]);
    assert.equal(d1.closed.length, 0);
    assert.equal(h.row('a').absent_scans, 1);
    const d2 = await h.scan();
    assert.deepEqual([...d2.absent], [['a', 2]]);
    assert.equal(d2.closed.length, 0);
    const r = h.row('a');
    assert.equal(r.absent_scans, 2);
    for (const k of ['edge', 'logged_edge', 'updated_at', 'first_seen_at', 'gaps']) assert.deepEqual(r[k], before[k], k);
    assert.deepEqual(h.kinds('a'), ['opened']);
  } finally {
    mock.timers.reset();
  }
});

test('the 3rd consecutive miss logs closed (with the last logged books) and deletes the row', async () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const h = harness();
    await h.scan(edge('a'));
    await h.scan();
    await h.scan();
    const d3 = await h.scan();
    assert.deepEqual(
      d3.closed.map((e) => e.id),
      ['a'],
    );
    assert.equal(d3.absent.size, 0);
    assert.equal(h.row('a'), undefined);
    assert.deepEqual(h.kinds('a'), ['opened', 'closed']);
    const closed = h.db.T.edge_events.at(-1);
    assert.deepEqual(closed.books, edge('a').booksUsed);
    assert.equal(closed.at, new Date(T0 + 3 * 60_000).toISOString());
    assert.equal(CLOSE_GRACE, 2);
  } finally {
    mock.timers.reset();
  }
});

test('absent -> present within the grace: no opened, gaps + 1, absent_scans 0, first_seen_at and anchor kept', async () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const h = harness();
    await h.scan(edge('a'));
    const first = h.row('a').first_seen_at;
    await h.scan();
    const back = await h.scan(edge('a'));
    assert.equal(back.opened.length, 0);
    assert.deepEqual([...back.returned], ['a']);
    assert.equal(h.row('a').absent_scans, 0);
    assert.equal(h.row('a').gaps, 1);
    assert.equal(h.row('a').first_seen_at, first);
    await h.scan();
    await h.scan(); // two misses again
    await h.scan(edge('a'));
    assert.equal(h.row('a').gaps, 2);
    assert.deepEqual(h.kinds('a'), ['opened']);
    assert.equal(h.db.T.edge_anchors.length, 1);
    assert.equal(h.db.T.edge_anchors[0].opened_seq, 1);
    // a steady scan keeps gaps
    await h.scan(edge('a'));
    assert.equal(h.row('a').gaps, 2);
  } finally {
    mock.timers.reset();
  }
});

test('a return that is counted while the logged baseline is not: logged at the return scan (first counted moment kept)', async () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const h = harness();
    await h.scan(edge('a', { tradable: false }));
    await h.scan();
    const d = await h.scan(edge('a'));
    assert.equal(d.opened.length, 0);
    assert.deepEqual(
      d.resized.map((e) => e.id),
      ['a'],
    );
    const evs = h.db.T.edge_events.map((e) => ({ seq: e.seq, kind: e.kind, payload: e.edge }));
    const q = qualifyingEvent(evs);
    assert.equal(q.seq, 2);
    assert.equal(h.db.T.edge_events[1].at, new Date(T0 + 2 * 60_000).toISOString());
  } finally {
    mock.timers.reset();
  }
});

test('a returning id with no material change logs nothing; a resize on return is judged against the logged baseline', async () => {
  const p = new Map([['a', { logged: edge('a'), absentScans: 2 }]]);
  const quiet = diffEdges(p, new Map([['a', edge('a', { shares: 90 })]]), { grace: 2 });
  assert.deepEqual([quiet.opened.length, quiet.resized.length, quiet.closed.length], [0, 0, 0]);
  const moved = diffEdges(p, new Map([['a', edge('a', { shares: 70 })]]), { grace: 2 });
  assert.deepEqual(
    moved.resized.map((e) => e.id),
    ['a'],
  );
  assert.deepEqual([...moved.returned], ['a']);
});

test('grace 0 (the default) is the old rule: closed on the first miss', () => {
  const d = diffEdges(new Map([['a', { logged: edge('a') }]]), new Map());
  assert.deepEqual(
    d.closed.map((e) => e.id),
    ['a'],
  );
  assert.equal(d.absent.size, 0);
});

test('0028 missing: SCAN GRACE OFF logged, old columns read, closed on the first miss, no grace columns written', async () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const h = harness({ noGrace: true });
    await h.scan(edge('a'));
    assert.ok(
      h.logs.some((m) => /SCAN GRACE OFF: edges_current\.absent_scans\/gaps missing \(42703\) — apply migration 0028/.test(m)),
      h.logs.join('\n'),
    );
    assert.equal('absent_scans' in h.row('a'), false);
    const d = await h.scan();
    assert.deepEqual(
      d.closed.map((e) => e.id),
      ['a'],
    );
    assert.equal(h.row('a'), undefined);
    assert.deepEqual(h.kinds('a'), ['opened', 'closed']);
    // writeScan refuses to keep an absent row it cannot mark
    const prev = await h.store.readCurrent();
    assert.equal(prev.graceColumns, false);
    await assert.rejects(
      h.store.writeScan({ next: new Map(), diff: { opened: [], resized: [], closed: [], absent: new Map([['x', 1]]), returned: new Set() }, prev }),
      /no absent_scans column \(apply 0028\)/,
    );
  } finally {
    mock.timers.reset();
  }
});

test('a real readCurrent error is not mistaken for 0028 missing', async () => {
  const db = fakeDb(
    { edges_current: [] },
    { hooks: { 'edges_current:select': () => ({ code: '57014', message: 'canceling statement due to statement timeout' }) } },
  );
  const s = makeSignalLogStore({ client: db, ...CFG, log: () => {} });
  await assert.rejects(s.readCurrent(), /readCurrent: canceling statement/);
});

test('runScan: grace from the store map; summary reports absent / returned / grace', async () => {
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  const leg = (n, key, endDate) => ({ marketId: `m${n}`, question: `Q${n}`, key, yesToken: `y${n}`, noToken: `n${n}`, endDate, fee: 0 });
  const structure = { family: 'threshold', direction: 'above', eventId: 'e1', legs: [leg(1, 1, '2027-03-31T00:00:00Z'), leg(2, 2, '2027-06-30T00:00:00Z')] };
  const universe = { structures: [structure], feeSchedules: [{ feesEnabled: false }], refreshedAt: new Date(NOW - 60_000).toISOString() };
  const writes = [];
  const run = (prev) =>
    runScan(
      {
        ingest: { getBooks: async () => new Map() }, // every book missing: no edges this scan
        store: {
          readUniverse: async () => universe,
          readCurrent: async () => prev,
          writeScan: async (x) => {
            writes.push(x);
          },
        },
        log: () => {},
      },
      { budgetMs: 50_000, now: NOW },
    );
  const prevOn = new Map([['x', { logged: edge('x'), absentScans: 0 }]]);
  const r1 = await run(prevOn);
  assert.equal(r1.grace, 2);
  assert.equal(r1.absent, 1);
  assert.equal(r1.closed, 0);
  const prevOff = new Map([['x', { logged: edge('x') }]]);
  prevOff.graceColumns = false;
  const r2 = await run(prevOff);
  assert.equal(r2.grace, 0);
  assert.equal(r2.absent, 0);
  assert.equal(r2.closed, 1);
});

test('calibration: 50% resize threshold (edges keep 25%); grace applies; bins_stale-style empty diff with grace 0 closes at once', () => {
  assert.equal(CAL_RESIZE_FRAC, 0.5);
  assert.equal(RESIZE_FRAC, 0.25);
  const s = (id, shares, o = {}) => ({
    id,
    kind: 'calibration',
    binKey: 'k',
    binsVersion: 'v1',
    shares,
    netPerShare: 0.05,
    evPerShare: 0.05,
    tradable: true,
    ...o,
  });
  const prev = new Map([['a', { logged: s('a', 100) }]]);
  assert.equal(diffCalibration(prev, new Map([['a', s('a', 60)]]), { k: {} }).diff.resized.length, 0); // −40%
  assert.equal(diffCalibration(prev, new Map([['a', s('a', 49)]]), { k: {} }).diff.resized.length, 1); // −51%
  assert.equal(diffEdges(new Map([['a', { logged: edge('a') }]]), new Map([['a', edge('a', { shares: 74 })]])).resized.length, 1); // edges: −26%
  const gone = diffCalibration(prev, new Map(), { k: {} });
  assert.deepEqual([...gone.diff.absent], [['a', 1]]);
  assert.equal(gone.closeReasons.size, 0);
  assert.equal(diffEdges(prev, new Map(), { grace: 0, resizeFrac: CAL_RESIZE_FRAC }).closed.length, 1);
});
