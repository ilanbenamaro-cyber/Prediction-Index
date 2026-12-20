// test/resize-cooldown.test.js — the resize cooldown (ruling 2026-12-18, PR 2.2b): a resize that keeps the counted status
// of the logged state is logged at most once per RESIZE_COOLDOWN_MS (60 min) per id; a counted-status change is logged
// at once (D35); the baseline does not move while a resize is held; a close carries the last LOGGED state; the JS
// writer and the log_scan twin (test/helpers/fake-log-scan.mjs) leave the same tables with the cooldown on.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './helpers/fake-postgrest.mjs';
import { fakeLogScan } from './helpers/fake-log-scan.mjs';
import { makeSignalLogStore, LOG_SCAN_RPC, LOGGED_DIFF_FIELDS } from '../lib/signal-log-store.mjs';
import { diffEdges, RESIZE_COOLDOWN_MS, CLOSE_GRACE } from '../lib/edges-diff.mjs';
import { diffCalibration, graceFor, runScan } from '../lib/scan-run.mjs';
import { readFlags, FLAG_DEFAULTS } from '../lib/flags.mjs';
import { qualifyingEvent } from '../core/record/score.js';

const T0 = Date.parse('2026-12-18T00:00:00Z');
const MIN = 60_000;
const iso = (m) => new Date(T0 + m * MIN).toISOString();
// counted = tradable and net >= $1
const e = (m, o = {}) => ({
  id: 'a',
  shares: 100,
  perShareCost: 0.9,
  netPerShare: 0.02,
  net: 2,
  tradable: true,
  booksSha256: 'h',
  booksUsed: [[{ price: 0.4, size: 1 }]],
  computedAt: iso(m),
  ...o,
});
const prevOf = (logged) => new Map([['a', { logged }]]);
const CD = { cooldownMs: 60 * MIN };

test('the shipped window is 60 min (flag default, env-overridable); off by default in the bare diff', () => {
  assert.equal(RESIZE_COOLDOWN_MS, 60 * MIN);
  assert.equal(FLAG_DEFAULTS.resizeCooldownMin, 60);
  assert.equal(readFlags({ FLAG_RESIZE_COOLDOWN_MIN: '15' }).resizeCooldownMin, 15);
  const w = [];
  assert.equal(readFlags({ FLAG_RESIZE_COOLDOWN_MIN: '-3' }, (x) => w.push(x)).resizeCooldownMin, 60);
  assert.match(w[0], /not a number >= 0/);
  assert.equal(diffEdges(prevOf(e(0)), new Map([['a', e(1, { shares: 50 })]])).resized.length, 1); // cooldownMs 0
});

test('a non-flip resize is held until the window has passed (59 min held, 60 min logged)', () => {
  const p = prevOf(e(0));
  const held = diffEdges(p, new Map([['a', e(59, { shares: 50 })]]), CD);
  assert.deepEqual([held.resized.length, held.cooled], [0, ['a']]);
  const due = diffEdges(p, new Map([['a', e(60, { shares: 50 })]]), CD);
  assert.deepEqual([due.resized.map((x) => x.id), due.cooled], [['a'], []]);
});

test('counted-status flips are logged at once, both ways, inside the window', () => {
  const into = diffEdges(prevOf(e(0, { tradable: false })), new Map([['a', e(1)]]), CD);
  assert.deepEqual(
    into.resized.map((x) => x.id),
    ['a'],
  );
  const out = diffEdges(prevOf(e(0)), new Map([['a', e(1, { tradable: false, shares: 50 })]]), CD);
  assert.deepEqual(
    out.resized.map((x) => x.id),
    ['a'],
  );
  // calibration too (counted via evPerShare * shares)
  const s = (m, o = {}) => ({
    id: 'c',
    kind: 'calibration',
    binKey: 'k',
    binsVersion: 'v',
    shares: 100,
    netPerShare: 0.005,
    evPerShare: 0.005,
    tradable: true,
    computedAt: iso(m),
    ...o,
  });
  const calPrev = new Map([['c', { logged: s(0, { evPerShare: 0.005 }) }]]); // $0.50: not counted
  assert.deepEqual(
    diffCalibration(calPrev, new Map([['c', s(2, { evPerShare: 0.02 })]]), { k: {} }, (p, n, o) =>
      diffEdges(p, n, { ...o, cooldownMs: 60 * MIN }),
    ).diff.resized.map((x) => x.id),
    ['c'],
  );
});

test('the baseline does not advance while a resize is held: drift is judged against the last LOGGED state', () => {
  let prev = prevOf(e(0, { shares: 100 }));
  const step = (m, shares) => diffEdges(prev, new Map([['a', e(m, { shares })]]), CD);
  assert.deepEqual(step(10, 70).cooled, ['a']); // −30 %, held
  assert.equal(prev.get('a').logged.shares, 100);
  const back = step(20, 95); // −5 % vs the logged 100: nothing to log at all
  assert.deepEqual([back.resized.length, back.cooled.length], [0, 0]);
  const late = step(61, 70); // window passed, still −30 % vs 100
  assert.deepEqual(
    late.resized.map((x) => x.shares),
    [70],
  );
  prev = prevOf(late.resized[0]);
  assert.deepEqual(step(70, 40).cooled, ['a']); // a new window from minute 61
});

test('a payload without a parseable computedAt is never held (older stored shape)', () => {
  const { computedAt, ...old } = e(0);
  void computedAt;
  assert.equal(diffEdges(prevOf(old), new Map([['a', e(1, { shares: 50 })]]), CD).resized.length, 1);
});

test('computedAt is read by the light readCurrent (LOGGED_DIFF_FIELDS) so the store-side diff can time the window', async () => {
  assert.ok(LOGGED_DIFF_FIELDS.includes('computedAt'));
  const db = fakeDb({ edges_current: [{ id: 'a', edge: e(0), logged_edge: e(0), first_seen_at: iso(0), updated_at: iso(0), absent_scans: 0, gaps: 0 }] });
  const s = makeSignalLogStore({
    client: db,
    current: 'edges_current',
    events: 'edge_events',
    anchors: 'edge_anchors',
    idCol: 'edge_id',
    payloadCol: 'edge',
    loggedCol: 'logged_edge',
    label: 'x',
    anchorRow: () => ({}),
    log: () => {},
  });
  assert.equal((await s.readCurrent()).get('a').logged.computedAt, iso(0));
});

const CFG = {
  current: 'edges_current',
  events: 'edge_events',
  anchors: 'edge_anchors',
  idCol: 'edge_id',
  payloadCol: 'edge',
  loggedCol: 'logged_edge',
  label: 'edges-store',
  rpcKind: 'edge',
  anchorRow: (x) => ({ per_share_cost: x.perShareCost, shares: x.shares }),
};

/** One scenario through a store: scans [minute, payload | null]. */
async function play(scanRpc, scans) {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const db = fakeDb({ edges_current: [], edge_events: [], edge_anchors: [] }, { rpcs: { [LOG_SCAN_RPC]: fakeLogScan } });
    const s = makeSignalLogStore({ client: db, ...CFG, scanRpc, log: () => {} });
    for (const [m, p] of scans) {
      mock.timers.setTime(T0 + m * MIN);
      const next = new Map(p ? [['a', p]] : []);
      const prev = await s.readCurrent();
      const diff = diffEdges(prev, next, { grace: graceFor(prev), cooldownMs: 60 * MIN });
      assert.equal((await s.writeScan({ next, diff, prev })).via, scanRpc ? 'rpc' : 'js');
    }
    return db.T;
  } finally {
    mock.timers.reset();
  }
}

test('a close after held resizes carries the last LOGGED state; JS writer and log_scan twin leave the same tables', async () => {
  const scans = [
    [0, e(0, { shares: 100 })], // opened
    [5, e(5, { shares: 60 })], // held
    [10, e(10, { shares: 40 })], // held
    [20, e(20, { tradable: false, shares: 40 })], // counted -> not counted: logged at once
    [30, e(30, { shares: 40 })], // back to counted: logged at once (first counted moment was minute 0)
    [40, e(40, { shares: 10 })], // held
    [41, null],
    [42, null],
    [43, null], // the 3rd miss closes
  ];
  const A = await play(false, scans);
  const B = await play(true, scans);
  const canon = (T) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(T)
          .sort()
          .map(([k, rows]) => [
            k,
            rows.map((r) =>
              Object.fromEntries(
                Object.entries(r)
                  .filter(([, v]) => v != null)
                  .sort(),
              ),
            ),
          ]),
      ),
    );
  assert.equal(canon(B), canon(A));
  const ev = A.edge_events;
  assert.deepEqual(
    ev.map((x) => [x.kind, x.at]),
    [
      ['opened', iso(0)],
      ['resized', iso(20)],
      ['resized', iso(30)],
      ['closed', iso(43)],
    ],
  );
  // the close carries the logged state of minute 30 (shares 40, counted), not the held minute-40 state
  assert.deepEqual([ev[3].edge.shares, ev[3].edge.computedAt], [40, iso(30)]);
  assert.equal(A.edges_current.length, 0);
  // first counted moment = minute 0, as without the cooldown
  assert.equal(qualifyingEvent(ev.map((x) => ({ seq: x.seq, kind: x.kind, payload: x.edge }))).seq, ev[0].seq);
  assert.equal(CLOSE_GRACE, 2);
});

test('runScan applies the cooldown to edges and reports cooled', async () => {
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  const leg = (n, key, endDate) => ({ marketId: `m${n}`, question: `Q${n}`, key, yesToken: `y${n}`, noToken: `n${n}`, endDate, fee: 0 });
  const structure = { family: 'threshold', direction: 'above', eventId: 'e1', legs: [leg(1, 1, '2027-03-31T00:00:00Z'), leg(2, 2, '2027-06-30T00:00:00Z')] };
  const universe = { structures: [structure], feeSchedules: [{ feesEnabled: false }], refreshedAt: new Date(NOW - 60_000).toISOString() };
  const book = (p, size) => ({ asks: [{ price: String(p), size: String(size) }] });
  const writes = [];
  const deps = (books, prev) => ({
    ingest: { getBooks: async () => books },
    store: {
      readUniverse: async () => universe,
      readCurrent: async () => prev,
      writeScan: async (x) => {
        writes.push(x);
        return { via: 'js' };
      },
    },
    log: () => {},
  });
  await runScan(
    deps(
      new Map([
        ['y1', book(0.42, 100)],
        ['n2', book(0.45, 100)],
      ]),
      new Map(),
    ),
    { budgetMs: 50_000, now: NOW },
  );
  const first = [...writes[0].next.values()][0];
  const prev = new Map([[first.id, { logged: first }]]);
  const r = await runScan(
    deps(
      new Map([
        ['y1', book(0.42, 40)],
        ['n2', book(0.45, 40)],
      ]),
      prev,
    ),
    { budgetMs: 50_000, now: NOW + 5 * MIN },
  );
  assert.equal(r.status, 'complete');
  assert.deepEqual([r.resized, r.cooled], [0, 1]); // 100 -> 40 shares, same counted status, 5 min later: held
});
