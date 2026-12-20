// test/home-read-rpcs.test.js — migration 0027: opened_counts(p_since), calibration_bins_summary() and the narrowed
// edges_list / calibration_list. The new reader must give the SAME page model as the PR 1.4 reader (legacy oracle) in
// every deploy state (0027 applied / only 0023 / neither), read no bins JSON and no event rows once 0027 is applied,
// fall back loudly while it is not, and the migration must keep the grant / search_path / invoker rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeDb } from './helpers/fake-postgrest.mjs';
import * as legacy from './fixtures/legacy/opportunities-list-read.legacy.mjs';
import {
  readOpportunitiesData,
  hydrateOpportunities,
  projectEdge,
  projectSignal,
  legAsksFromBooks,
  checkCacheEntrySize,
  packEdge,
  packSignal,
  unpackEdge,
  unpackSignal,
  EDGE_KEYS,
  LEG_KEYS,
  SIGNAL_KEYS,
  BIN_KEYS,
  EDGE_LIST_COLS,
  CAL_LIST_COLS,
  EDGE_LIST_COLS_0023,
  CAL_LIST_COLS_0023,
  OPENED_RPC,
  BINS_RPC,
  DAY_MS,
} from '../lib/opportunities-list-read.mjs';
import { buildOpportunities, parseOppParams, binsSummary } from '../lib/opportunities-format.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();
const UP = 'supabase/migrations/0027_home_read_rpcs.sql';
const DOWN = 'supabase/migrations/0027_home_read_rpcs_down.sql';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const hex = (c) => c.repeat(16);
const H = 3_600_000;

// ── fixtures: full-width rows as the scan writes them (tokens, fee info, book hashes, booksUsed…) ──────────────
const leg = (n, side, extra = {}) => ({ side, slug: `m-${n}`, token: `${n}`.repeat(70), marketId: `${1000 + n}`, question: `Will X reach ${n}?`, ...extra });
const edge = (c, over = {}) => ({
  id: hex(c),
  family: 'threshold',
  eventId: '42',
  eventSlug: 'x-reach',
  eventTitle: 'Will X reach ___?',
  legs: [leg(1, 'YES'), leg(2, 'NO'), leg(3, 'NO')],
  booksUsed: [
    [
      { price: 0.41, size: 10 },
      { price: 0.42, size: 3 },
    ],
    [],
    [{ price: '0.274', size: '7' }],
  ],
  booksSha256: 'f'.repeat(64),
  maxLevels: 5,
  minOrderShares: 5,
  gross: 0.4,
  payout: 1,
  shares: 10,
  perShareCost: 0.9,
  net: 3,
  netPerShare: 0.3,
  daysToResolution: 5,
  annualized: 2.1,
  tradable: true,
  computedAt: ago(20_000),
  reason: null,
  ...over,
});
const signal = (c, over = {}) => ({
  id: hex(c),
  kind: 'calibration',
  marketId: `m${c}`,
  eventId: '7',
  question: `Will ${c} happen?`,
  eventTitle: 'Things',
  eventSlug: 'things',
  slug: `thing-${c}`,
  token: '9'.repeat(70),
  side: 'NO',
  ask: 0.95,
  category: 'crypto',
  horizon: 'H2',
  band: 0,
  impliedYes: 0.05,
  endDate: '2027-01-01T00:00:00.000Z',
  binKey: 'crypto|0|H2',
  binsVersion: 'v2',
  bin: { k: 5, n: 1785, hi: 0.0065, lo: 0.0012, rate: 0.0028, direction: 'under', meanPrice: 0.011 },
  feeInfo: { feeSchedule: { rate: 0.01, exponent: 1, takerOnly: true, rebateRate: 0.2 }, feesEnabled: true },
  booksUsed: [[{ price: 0.95, size: 100 }]],
  booksSha256: 'e'.repeat(64),
  evPerShare: 0.04,
  netPerShare: 0.04,
  edgeAtBound: 0.02,
  perShareFee: 0.0001,
  shares: 100,
  perShareCost: 0.951,
  minOrderShares: 5,
  daysToEnd: 13.4,
  tradable: true,
  computedAt: ago(30_000),
  reason: null,
  ...over,
});
const cur = (id, payloadKey, payload, firstSeenMs) => ({
  id,
  [payloadKey]: payload,
  [`logged_${payloadKey}`]: payload,
  first_seen_at: ago(firstSeenMs),
  updated_at: ago(10_000),
});

function seed() {
  const edges = [
    cur(hex('a'), 'edge', edge('a'), 3 * H),
    cur(hex('b'), 'edge', edge('b', { tradable: false, reason: 'below_min_order', net: 0.2, eventTitle: '' }), 30 * 60_000),
    cur(hex('c'), 'edge', edge('c', { computedAt: ago(3 * H), legs: [leg(4, 'YES', { question: null }), leg(5, 'NO')], booksUsed: 'n/a' }), 2 * DAY_MS),
    cur(hex('d'), 'edge', edge('d', { net: 9, netPerShare: 0.9, daysToResolution: 40 }), 5 * 60_000),
  ];
  const cals = [
    cur(hex('1'), 'signal', signal('1'), 6 * H),
    cur(hex('2'), 'signal', signal('2', { groupItemTitle: '$1,900', side: 'YES', bin: null }), 20 * H),
    cur(hex('3'), 'signal', signal('3', { eventSlug: undefined, tradable: false, reason: 'stale_book', evPerShare: 0.5 }), 60_000),
  ];
  for (const r of cals) if (r.signal.eventSlug === undefined) delete r.signal.eventSlug;
  let seq = 0;
  const ev = (idKey, id, kind, atMs) => ({ seq: ++seq, [idKey]: id, kind, at: ago(atMs) });
  const edgeEvents = [
    ev('edge_id', hex('a'), 'opened', 2 * H),
    ev('edge_id', hex('a'), 'opened', 5 * H),
    ev('edge_id', hex('a'), 'opened', 7 * H),
    ev('edge_id', hex('a'), 'opened', 2 * DAY_MS),
    ev('edge_id', hex('a'), 'resized', 60_000),
    ev('edge_id', hex('b'), 'opened', 20 * 60_000),
    ev('edge_id', hex('9'), 'opened', H),
    ev('edge_id', hex('9'), 'opened', 2 * H),
    ev('edge_id', hex('9'), 'closed', 30 * 60_000), // closed: not current
    ev('edge_id', hex('d'), 'opened', 23 * H),
  ];
  const calEvents = [
    ev('signal_id', hex('1'), 'opened', 3 * H),
    ev('signal_id', hex('1'), 'closed', 2 * H),
    ev('signal_id', hex('1'), 'opened', H),
    ev('signal_id', hex('3'), 'opened', 60_000),
    ev('signal_id', hex('8'), 'opened', 4 * H),
  ];
  const binsRow = (version, builtMs, statuses) => ({
    version,
    built_at: ago(builtMs),
    sample_count: 9,
    market_count: 114_878,
    watermark: ago(DAY_MS),
    config: { a: 1 },
    bins: statuses.map((status, i) => ({
      key: `k${i}`,
      status,
      k: 1,
      n: 100,
      rate: 0.1,
      lo: 0.05,
      hi: 0.2,
      train: { n: 50 },
      test: { n: 50 },
      category: 'crypto',
      horizon: 'H1',
      band: i,
      direction: 'under',
      meanPrice: 0.1,
    })),
  });
  return {
    edges_current: edges,
    calibration_current: cals,
    edge_events: edgeEvents,
    calibration_events: calEvents,
    calibration_bins: [
      binsRow('v1', 2 * DAY_MS, ['live']),
      binsRow('v2', H, ['live', 'live', 'collecting', 'unconfirmed', 'collecting', 'retired', 'collecting']),
    ],
  };
}

// ── JS twins of the SQL objects (0023 views, 0027 views, 0027 RPCs) over the seed ─────────────────────────────
const without = (o, k) => {
  if (!o || typeof o !== 'object') return o;
  const { [k]: _d, ...r } = o;
  return r;
}; // eslint-disable-line no-unused-vars
const legAsksSql = (e) => (Array.isArray(e?.booksUsed) ? legAsksFromBooks(e.booksUsed) : null);
const views0023 = (T) => ({
  edges_list: T.edges_current.map((c) => ({
    id: c.id,
    edge: without(c.edge, 'booksUsed'),
    leg_asks: legAsksSql(c.edge),
    first_seen_at: c.first_seen_at,
    updated_at: c.updated_at,
  })),
  calibration_list: T.calibration_current.map((c) => ({
    id: c.id,
    signal: without(c.signal, 'booksUsed'),
    first_seen_at: c.first_seen_at,
    updated_at: c.updated_at,
  })),
});
const views0027 = (T) => ({
  edges_list: T.edges_current.map((c) => ({
    id: c.id,
    edge: projectEdge(c.edge),
    leg_asks: legAsksSql(c.edge),
    first_seen_at: c.first_seen_at,
    updated_at: c.updated_at,
    packed: packEdge(c.edge),
  })),
  calibration_list: T.calibration_current.map((c) => ({
    id: c.id,
    signal: projectSignal(c.signal),
    first_seen_at: c.first_seen_at,
    updated_at: c.updated_at,
    packed: packSignal(c.signal),
  })),
});
// 0023's views have no packed column: PostgREST answers 42703 when a select names it
const noPacked = Object.fromEntries(
  ['edges_list', 'calibration_list'].map((v) => [
    `${v}:select`,
    (_T, q) => (/\bpacked\b/.test(q.cols) ? { code: '42703', message: `column ${v}.packed does not exist` } : null),
  ]),
);
const rpcs0027 = {
  [OPENED_RPC]: (T, { p_since }) => {
    const out = [];
    for (const [kind, log, idCol, current] of [
      ['edge', T.edge_events, 'edge_id', T.edges_current],
      ['calibration', T.calibration_events, 'signal_id', T.calibration_current],
    ]) {
      const ids = new Set(current.map((c) => c.id));
      const m = new Map();
      for (const e of log) if (e.kind === 'opened' && e.at >= p_since && ids.has(e[idCol])) m.set(e[idCol], (m.get(e[idCol]) ?? 0) + 1);
      for (const [id, n] of m) out.push({ kind, id, n });
    }
    return out;
  },
  [BINS_RPC]: (T) => {
    const b = [...T.calibration_bins].sort((x, y) => (x.built_at < y.built_at ? 1 : -1))[0];
    if (!b) return [];
    const s = binsSummary(b.bins);
    return [{ version: b.version, market_count: b.market_count, ...s }];
  },
};

const STATES = {
  '0027 applied': (T) => fakeDb({ ...T, ...views0027(T) }, { rpcs: rpcs0027 }),
  'only 0023': (T) => fakeDb({ ...T, ...views0023(T) }, { hooks: noPacked }),
  neither: (T) => fakeDb(T, { missing: ['edges_list', 'calibration_list'] }),
};
const FILTERS = [{}, { type: 'statistical' }, { all: '1', small: '1' }, { type: 'guaranteed', min: '5', days: '10' }, { open: `c:${hex('1')}` }];
const model = (d, sp) => buildOpportunities({ ...hydrateOpportunities(JSON.parse(JSON.stringify(d))), filters: parseOppParams(sp), nowMs: NOW });
const quiet = () => {};

test('same page model as the PR 1.4 reader in every deploy state (0027 / only 0023 / neither)', async () => {
  const T = seed();
  const old = await legacy.readOpportunitiesData(fakeDb({ ...T, ...views0023(T) }, { hooks: noPacked }), { now: () => NOW, log: quiet });
  // the PR 1.4 code keeps working on 0027's views (deploy order: SQL before code)
  const old27 = await legacy.readOpportunitiesData(STATES['0027 applied'](T), { now: () => NOW, log: quiet });
  for (const sp of FILTERS) assert.deepEqual(model(old27, sp), model(old, sp), `PR 1.4 code on 0027 ${JSON.stringify(sp)}`);
  assert.equal(old.source, 'list');
  const results = {};
  for (const [name, mk] of Object.entries(STATES)) {
    const d = await readOpportunitiesData(mk(T), { now: () => NOW, log: quiet });
    results[name] = d;
    for (const sp of FILTERS) assert.deepEqual(model(d, sp), model(old, sp), `${name} ${JSON.stringify(sp)}`);
    assert.deepEqual(d.bins, old.bins, name);
    assert.equal(d.lastEventAt, old.lastEventAt, name);
  }
  // the fixture exercises what it should: reopen counts, a flickering item, bins summary from the NEWEST row
  const m = model(results['0027 applied'], { all: '1', small: '1' });
  const byId = Object.fromEntries(m.table.map((it) => [it.id, it]));
  assert.equal(byId[hex('a')].stability.reopens, 3);
  assert.equal(byId[hex('a')].stability.label, 'flickering');
  assert.equal(byId[hex('1')].stability.reopens, 2);
  assert.deepEqual(
    byId[hex('a')].legs.map((l) => l.ask),
    [0.41, null, '0.274'],
  );
  assert.deepEqual(results['0027 applied'].bins, { version: 'v2', marketCount: 114_878, live: 2, collecting: 3, unconfirmed: 1 });
  // and the cached entry itself is identical whichever migrations are applied (only source differs)
  const strip = ({ source: _s, ...rest }) => rest; // eslint-disable-line no-unused-vars
  assert.deepEqual(strip(results['only 0023']), strip(results['0027 applied']));
  assert.deepEqual(strip(results.neither), strip(results['0027 applied']));
  assert.equal(results['0027 applied'].source, 'list');
  assert.equal(results['only 0023'].source, 'fallback');
  assert.ok(checkCacheEntrySize(results['0027 applied']) < checkCacheEntrySize(old));
});

test('0027 applied: no bins JSON, no event rows, narrow list columns, nothing the list does not render', async () => {
  const T = seed();
  const db = STATES['0027 applied'](T);
  const logs = [];
  const d = await readOpportunitiesData(db, { now: () => NOW, log: (m) => logs.push(m) });
  assert.deepEqual(logs, []);
  assert.ok(!db.log.some((q) => q.t === 'calibration_bins'), 'calibration_bins is never selected');
  const ev = db.log.filter((q) => q.t === 'edge_events' || q.t === 'calibration_events');
  assert.deepEqual(
    ev.map((q) => [q.t, q.cols, q.lim]),
    [['edge_events', 'at', 1]],
    'only the one-row last-event read',
  );
  // the current tables are read only for 0028's absent ids (close grace: id + absent_scans, absent_scans > 0) and for
  // 6.4's flagged ids (id + the flag, plus the legs for edges, where the payload's resolution is not null)
  const cur = db.log.filter((x) => x.t === 'edges_current' || x.t === 'calibration_current');
  for (const q of cur) {
    if (q.cols === 'id, absent_scans') {
      assert.deepEqual(q.desc, [['gt', 'absent_scans', 0]]);
      continue;
    }
    const col = q.t === 'edges_current' ? 'edge' : 'signal';
    assert.equal(q.cols, col === 'edge' ? 'id, resolution:edge->resolution, legs:edge->legs' : 'id, resolution:signal->resolution');
    assert.deepEqual(q.desc, [['not', `${col}->>resolution`, ['is', null]]]);
  }
  assert.equal(cur.length, 4);
  assert.deepEqual(
    db.log
      .filter((q) => q.t.endsWith('_list'))
      .map((q) => [q.t, q.cols])
      .sort(),
    [
      ['calibration_list', CAL_LIST_COLS],
      ['edges_list', EDGE_LIST_COLS],
    ],
  );
  assert.equal(EDGE_LIST_COLS, 'packed, leg_asks, first_seen_at');
  assert.equal(CAL_LIST_COLS, 'packed, first_seen_at');
  const rpc = db.log.find((q) => q.t === `rpc:${OPENED_RPC}`);
  assert.deepEqual(rpc.args, { p_since: new Date(NOW - DAY_MS).toISOString() });
  assert.deepEqual(rpc.rng, [0, 999], 'paged (PostgREST 1,000-row cap)');
  // the counts carry only listed ids (hex 9 / 8 are not current)
  assert.deepEqual(
    new Map(d.openedEdges),
    new Map([
      [hex('a'), 3],
      [hex('b'), 1],
      [hex('d'), 1],
    ]),
  );
  assert.deepEqual(
    new Map(d.openedCal),
    new Map([
      [hex('1'), 2],
      [hex('3'), 1],
    ]),
  );
  // projection pins
  for (const r of d.edgeRows) {
    assert.deepEqual(Object.keys(r).sort(), ['edge', 'first_seen_at', 'leg_asks']);
    assert.ok(
      Object.keys(r.edge).every((k) => EDGE_KEYS.includes(k)),
      Object.keys(r.edge).join(),
    );
    for (const l of r.edge.legs) assert.ok(Object.keys(l).every((k) => LEG_KEYS.includes(k)));
  }
  for (const r of d.calRows) {
    assert.deepEqual(Object.keys(r).sort(), ['first_seen_at', 'signal']);
    assert.ok(
      Object.keys(r.signal).every((k) => SIGNAL_KEYS.includes(k)),
      Object.keys(r.signal).join(),
    );
    if (r.signal.bin) assert.ok(Object.keys(r.signal.bin).every((k) => BIN_KEYS.includes(k)));
  }
  const blob = JSON.stringify(d);
  for (const k of ['booksUsed', 'booksSha256', 'token', 'feeInfo', 'meanPrice', 'eventId', 'updated_at', '"train"', '"status"'])
    assert.ok(!blob.includes(k), k);
  assert.deepEqual(Object.keys(d.bins).sort(), ['collecting', 'live', 'marketCount', 'unconfirmed', 'version']);
  // present-but-null keys survive the projection; absent keys stay absent
  const c = d.edgeRows.find((r) => r.edge.id === hex('c'));
  assert.equal(c.edge.legs[0].question, null);
  assert.equal(c.leg_asks, null);
  assert.equal('eventSlug' in d.calRows.find((r) => r.signal.id === hex('3')).signal, false);
  assert.equal(d.calRows.find((r) => r.signal.id === hex('2')).signal.bin, null);
});

test('RPCs missing (0027 not applied): loud fallback to the old reads; any other RPC error throws', async () => {
  const T = seed();
  const db = STATES['only 0023'](T);
  const logs = [];
  const d = await readOpportunitiesData(db, { now: () => NOW, log: (m) => logs.push(m) });
  assert.equal(d.source, 'fallback');
  assert.equal(logs.length, 4);
  for (const v of ['edges_list', 'calibration_list'])
    assert.ok(
      logs.some((m) => m === `OPPORTUNITIES FALLBACK: ${v}.packed missing (42703); reading ${v} payload objects — apply migration 0027`),
      v,
    );
  assert.ok(db.log.some((q) => q.t === 'edges_list' && q.cols === EDGE_LIST_COLS_0023));
  assert.ok(db.log.some((q) => q.t === 'calibration_list' && q.cols === CAL_LIST_COLS_0023));
  assert.ok(logs.some((m) => /^OPPORTUNITIES FALLBACK: rpc opened_counts missing \(PGRST202\);.*apply migration 0027/.test(m)));
  assert.ok(logs.some((m) => /^OPPORTUNITIES FALLBACK: rpc calibration_bins_summary missing \(PGRST202\);.*apply migration 0027/.test(m)));
  assert.ok(db.log.some((q) => q.t === 'calibration_bins' && q.cols === 'version, market_count, bins'));
  assert.ok(db.log.some((q) => q.t === 'edge_events' && q.cols === 'seq, edge_id'));
  // 42883 (undefined_function from Postgres itself) degrades the same way
  const pg = fakeDb(
    { ...T, ...views0027(T) },
    {
      hooks: { [`rpc:${OPENED_RPC}`]: () => ({ code: '42883', message: 'function public.opened_counts(timestamp with time zone) does not exist' }) },
      rpcs: rpcs0027,
    },
  );
  const l2 = [];
  await readOpportunitiesData(pg, { now: () => NOW, log: (m) => l2.push(m) });
  assert.equal(l2.length, 1);
  assert.match(l2[0], /rpc opened_counts missing \(42883\)/);
  // a real error never degrades (nor another missing column)
  const otherCol = fakeDb(
    { ...T, ...views0027(T) },
    { rpcs: rpcs0027, hooks: { 'edges_list:select': () => ({ code: '42703', message: 'column edges_list.leg_asks does not exist' }) } },
  );
  await assert.rejects(readOpportunitiesData(otherCol, { now: () => NOW, log: quiet }), /leg_asks does not exist/);
  for (const name of [OPENED_RPC, BINS_RPC]) {
    const bad = fakeDb(
      { ...T, ...views0027(T) },
      { rpcs: rpcs0027, hooks: { [`rpc:${name}`]: () => ({ code: '57014', message: 'canceling statement due to statement timeout' }) } },
    );
    await assert.rejects(readOpportunitiesData(bad, { now: () => NOW, log: quiet }), /statement timeout/, name);
  }
  // no bins row yet -> null, from either path
  const empty = { ...T, calibration_bins: [] };
  assert.equal((await readOpportunitiesData(STATES['0027 applied'](empty), { now: () => NOW, log: quiet })).bins, null);
  assert.equal((await readOpportunitiesData(STATES['only 0023'](empty), { now: () => NOW, log: quiet })).bins, null);
});

test('projectEdge / projectSignal: key picks, null-safe, idempotent', () => {
  assert.equal(projectEdge(null), null);
  assert.equal(projectSignal(undefined), undefined);
  const e = projectEdge(edge('a'));
  assert.deepEqual(projectEdge(e), e);
  assert.deepEqual(Object.keys(e).sort(), [...EDGE_KEYS].sort());
  assert.deepEqual(Object.keys(e.legs[0]).sort(), [...LEG_KEYS].sort());
  const s = projectSignal(signal('1', { groupItemTitle: 'x' }));
  assert.deepEqual(projectSignal(s), s);
  assert.deepEqual(Object.keys(s).sort(), [...SIGNAL_KEYS].sort());
  assert.deepEqual(Object.keys(s.bin).sort(), [...BIN_KEYS].sort());
  assert.deepEqual(projectEdge({ id: 'x', legs: 'odd' }), { id: 'x', legs: 'odd' });
});

test('packed tuples: unpack(pack(x)) = project(x), absent vs present-null kept, compact and key-less', () => {
  const T = seed();
  for (const r of T.edges_current) assert.deepEqual(unpackEdge(JSON.parse(JSON.stringify(packEdge(r.edge)))), projectEdge(r.edge));
  for (const r of T.calibration_current) assert.deepEqual(unpackSignal(JSON.parse(JSON.stringify(packSignal(r.signal)))), projectSignal(r.signal));
  const odd = [{ id: 'x' }, {}, { id: 'x', legs: [], reason: null }, { id: 'x', legs: [{}, { side: 'NO', question: null }, 'raw'] }, { id: 'x', legs: null }];
  for (const e of odd) assert.deepEqual(unpackEdge(packEdge(e)), projectEdge(e), JSON.stringify(e));
  for (const s of [{ id: 'y', bin: null }, { id: 'y', bin: {} }, { id: 'y', bin: { rate: null, n: 3 } }, { groupItemTitle: null }])
    assert.deepEqual(unpackSignal(packSignal(s)), projectSignal(s), JSON.stringify(s));
  for (const v of [null, 7, 'x']) {
    assert.equal(packEdge(v), v);
    assert.equal(unpackEdge(v), v);
    assert.equal(unpackSignal(packSignal(v)), v);
  }
  // mask: bit i = key i absent
  const p = packEdge({ family: 'f' });
  assert.equal(p.length, EDGE_KEYS.length + 1);
  assert.equal(p[0], 2 ** EDGE_KEYS.length - 1 - 2 ** EDGE_KEYS.indexOf('family'));
  assert.deepEqual(packEdge({ id: 'x', reason: null }).slice(-1), [null]);
  const full = T.calibration_current[0].signal;
  assert.ok(JSON.stringify(packSignal(full)).length < 0.75 * JSON.stringify(projectSignal(full)).length);
});

// ── migration lint ─────────────────────────────────────────────────────────────────────────────────────────
const sqlList = (s) => [...s.matchAll(/'([a-z]+)'/gi)].map((m) => m[1]);

test('0027 RPCs: sql stable, security invoker, empty search_path, revoked from public/anon/authenticated, service_role only', () => {
  const up = sql(UP);
  assert.match(
    up,
    /create or replace function public\.opened_counts\(p_since timestamptz\) returns table \(kind text, id text, n bigint\) language sql stable security invoker set search_path = ''/,
  );
  assert.match(
    up,
    /create or replace function public\.calibration_bins_summary\(\) returns table \(version text, market_count int, live bigint, collecting bigint, unconfirmed bigint\) language sql stable security invoker set search_path = ''/,
  );
  for (const f of ['opened_counts\\(timestamptz\\)', 'calibration_bins_summary\\(\\)']) {
    assert.match(up, new RegExp(`revoke execute on function public\\.${f} from public, anon, authenticated;`), f);
    assert.match(up, new RegExp(`grant execute on function public\\.${f} to service_role;`), f);
  }
  assert.doesNotMatch(up, /security definer/);
  assert.doesNotMatch(up, /grant[^;]*to (public|anon|authenticated)/);
  assert.match(up, /notify pgrst, 'reload schema';/);
  // the partial-index predicate of 0023, literally, on both logs; only current ids
  for (const [t, id, c] of [
    ['edge_events', 'edge_id', 'edges_current'],
    ['calibration_events', 'signal_id', 'calibration_current'],
  ]) {
    assert.match(
      up,
      new RegExp(
        `from public\\.${t} e where e\\.kind = 'opened' and e\\.at >= p_since and exists \\(select 1 from public\\.${c} c where c\\.id = e\\.${id}\\) group by e\\.${id}`,
      ),
      t,
    );
  }
  assert.match(sql('supabase/migrations/0023_event_indexes.sql'), /on public\.edge_events \(at\) where kind = 'opened'/);
  // bins summary: the latest row, the three statuses binsSummary counts, never the bins JSON returned
  assert.match(up, /from public\.calibration_bins cb order by cb\.built_at desc limit 1/);
  for (const st of ['live', 'collecting', 'unconfirmed'])
    assert.match(up, new RegExp(`count\\(\\*\\) filter \\(where x\\.bin ->> 'status' = '${st}'\\)::bigint`), st);
  assert.match(read('lib/opportunities-format.mjs'), /return \{ live: c\('live'\), collecting: c\('collecting'\), unconfirmed: c\('unconfirmed'\) \};/);
});

test('0027 views: 0023 columns first, then packed (create or replace), security_invoker, key lists equal the JS projection', () => {
  const up = sql(UP);
  const edgeView = up.slice(up.indexOf('create or replace view public.edges_list'), up.indexOf('create or replace view public.calibration_list'));
  const calView = up.slice(up.indexOf('create or replace view public.calibration_list'), up.indexOf('revoke all on public.edges_list'));
  assert.match(edgeView, /^create or replace view public\.edges_list with \(security_invoker = on\) as select c\.id, case /);
  assert.match(
    edgeView,
    /end as edge, case when jsonb_typeof\(c\.edge -> 'booksused'\) = 'array' then \(select coalesce\(jsonb_agg\(b -> 0 -> 'price' order by o\), '\[\]'::jsonb\) from jsonb_array_elements\(c\.edge -> 'booksused'\) with ordinality as t\(b, o\)\) end as leg_asks, c\.first_seen_at, c\.updated_at, case /,
  );
  assert.match(calView, /^create or replace view public\.calibration_list with \(security_invoker = on\) as select c\.id, case /);
  assert.match(calView, /end as signal, c\.first_seen_at, c\.updated_at, case /);
  // the SQL key lists (raw file: keep the camelCase) are exactly the JS constants
  const raw = read(UP).replace(/--.*$/gm, '');
  const lists = [...raw.matchAll(/where (?:k|lk|bk) in \(([^)]*)\)/g)].map((m) => sqlList(m[1]));
  assert.equal(lists.length, 4);
  const [legKeys, edgeKeys, binKeys, signalKeys] = lists;
  assert.deepEqual(legKeys, [...LEG_KEYS]);
  assert.deepEqual(edgeKeys, [...EDGE_KEYS]);
  assert.deepEqual(binKeys, [...BIN_KEYS]);
  assert.deepEqual(signalKeys, [...SIGNAL_KEYS]);
  // the packed tuples: ORDERED key lists (position = slot), the same constants
  const packedLists = [...raw.matchAll(/unnest\(array\[([^\]]*)\]\)\s+with ordinality as (\w+)\(key, i\)/g)].map((m) => [m[2], sqlList(m[1])]);
  assert.deepEqual(
    packedLists.map(([a]) => a),
    ['lk', 'k', 'bk', 'k'],
  );
  assert.deepEqual(
    packedLists.map(([, l]) => l),
    [[...LEG_KEYS], [...EDGE_KEYS], [...BIN_KEYS], [...SIGNAL_KEYS]],
  );
  for (const v of [edgeView.trim(), calView.trim()]) {
    assert.match(
      v,
      /c\.updated_at, case when jsonb_typeof\(c\.(edge|signal)\) = 'object' then \(select array_to_json\( array\[to_json\(bit_or\(case when c\.\1 \? k\.key then 0::bigint else 1::bigint << \(k\.i::int - 1\) end\)\)\]/,
    );
    assert.match(v, /else c\.(edge|signal)::json end as packed from public\.\w+_current c;$/);
    assert.match(v, /case when not \(c\.(edge|signal) \? k\.key\) then 'null'::json/);
  }
  assert.doesNotMatch(up, /logged_edge|logged_signal/);
  for (const v of ['edges_list', 'calibration_list']) {
    assert.match(up, new RegExp(`revoke all on public\\.${v} from public, anon, authenticated;`), v);
    assert.match(up, new RegExp(`grant select on public\\.${v} to service_role;`), v);
  }
});

test('the JS key lists cover every payload field edgeItem / calItem read', () => {
  const fmt = read('lib/opportunities-format.mjs');
  const body = (name) => fmt.slice(fmt.indexOf(`export function ${name}(`), fmt.indexOf('\n}\n', fmt.indexOf(`export function ${name}(`)));
  const used = (src, v) => [...new Set([...src.matchAll(new RegExp(`\\b${v}\\??\\.(\\w+)`, 'g'))].map((m) => m[1]))];
  const eUsed = used(body('edgeItem'), 'e').filter((k) => k !== 'legs');
  for (const k of eUsed) assert.ok(EDGE_KEYS.includes(k), `edge.${k}`);
  for (const k of used(body('edgeItem'), 'l')) assert.ok(LEG_KEYS.includes(k), `leg.${k}`);
  for (const k of used(body('calItem'), 's').filter((x) => x !== 'bin')) assert.ok(SIGNAL_KEYS.includes(k), `signal.${k}`);
  for (const k of used(body('calItem'), 'bin')) assert.ok(BIN_KEYS.includes(k), `bin.${k}`);
  for (const k of ['rate', 'lo', 'hi']) assert.ok(BIN_KEYS.includes(k)); // sideView
  // the screener helpers edgeItem calls read legs[].question / legs[].side only
  const sf = read('lib/screener-format.mjs');
  const helpers = ['function usablePrefix', 'export function eventTitle', 'export function legLabels', 'export function tradeText']
    .map((h) => sf.slice(sf.indexOf(h), sf.indexOf('\n}\n', sf.indexOf(h))))
    .join('\n');
  for (const k of used(helpers, 'l')) assert.ok(LEG_KEYS.includes(k), `helper leg.${k}`);
  assert.ok(used(helpers, 'l').length >= 2);
});

test('0027 down drops both RPCs and restores the 0023 views verbatim', () => {
  const down = sql(DOWN);
  assert.match(down, /drop function if exists public\.opened_counts\(timestamptz\);/);
  assert.match(down, /drop function if exists public\.calibration_bins_summary\(\);/);
  const v23 = sql('supabase/migrations/0023_event_indexes.sql');
  for (const v of ['edges_list', 'calibration_list']) {
    const pick = (s) => {
      const i = s.indexOf(` view public.${v} with`);
      return s.slice(i, s.indexOf(';', i) + 1);
    };
    assert.equal(pick(down), pick(v23), v);
    assert.match(down, new RegExp(`drop view if exists public\\.${v};`), v); // CREATE OR REPLACE cannot drop packed
    assert.match(down, new RegExp(`grant select on public\\.${v} to service_role;`), v);
  }
  assert.match(down, /notify pgrst, 'reload schema';/);
});

test('the egress yardstick measures the new path and may call the two read-only RPCs', () => {
  const src = read('scripts/dry/measure-egress.mjs');
  assert.match(src, /const ALLOWED_RPC = \[[^\]]*'opened_counts'[^\]]*\]/);
  assert.match(src, /const ALLOWED_RPC = \[[^\]]*'calibration_bins_summary'[^\]]*\]/);
  assert.match(src, /\['page\.home\.opportunities', 'page', 0, async \(\) => \{\n\s+const d = await readOpportunitiesData\(client/);
});
