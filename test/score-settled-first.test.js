// test/score-settled-first.test.js — perf 2.8: the hourly scorer reads events ONLY for signals that can be scored this
// run (every leg settled per gamma, a live pending row, unknown/malformed legs, the probe fixture). Old = the whole-log
// path (store without readUnscoredLegs: readUnscoredSignalLogs, PR 1.3); new = readUnscoredLegs + readSignalLogsFor.
// Both run through the real runScore over the same fake PostgREST tables and gamma; the signal_scores rows and the
// display rows must be identical (as sets: the slice order differs), and so must the tallies and the error lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb, wholeColumns } from './helpers/fake-postgrest.mjs';
import { NOW, fixture } from './helpers/score-fixture.mjs';
import { readUnscoredSignalLogs, readUnscoredLegs, readSignalLogsFor, readLiveScores, toRow, LEG_FIRST_WINDOW, LEG_WINDOW } from '../lib/record-store.mjs';
import { runScore, chooseSettled, PREFETCH_IDS } from '../lib/score-run.mjs';
import { SCHEMA_PROBE_EDGE_ID } from '../lib/probe-fixtures.mjs';

const OLD = (c) => ({ readLiveScores: () => readLiveScores(c), readUnscoredSignalLogs: (live) => readUnscoredSignalLogs(live, c) });
const NEW = (c) => ({
  readLiveScores: () => readLiveScores(c),
  readUnscoredLegs: (live) => readUnscoredLegs(live, c),
  readSignalLogsFor: (live, only) => readSignalLogsFor(live, only, c),
});

const settled = (id, won) => ({
  id,
  closed: true,
  umaResolutionStatus: 'resolved',
  outcomes: '["Yes","No"]',
  outcomePrices: won ? '["1","0"]' : '["0","1"]',
  closedTime: '2026-12-10 00:00:00+00',
});
const voidM = (id) => ({
  id,
  closed: true,
  resolutionStatus: 'resolved',
  outcomes: '["Yes","No"]',
  outcomePrices: '["0.5","0.5"]',
  closedTime: '2026-12-10 00:00:00+00',
});
const closedUnresolved = (id) => ({
  id,
  closed: true,
  umaResolutionStatus: 'proposed',
  outcomes: '["Yes","No"]',
  outcomePrices: '["1","0"]',
  closedTime: '2026-11-01 00:00:00+00',
});

/** Deterministic cases on top of the random fixture: wide edges (leg windows), partially settled, void, malformed
 *  legs, the probe fixture, an inherited exclusion on an open signal, calibration settled / open / malformed. */
function withCases({ T, markets }) {
  let seq = Math.max(...T.edge_events.map((e) => e.seq), ...T.calibration_events.map((e) => e.seq));
  let sid = Math.max(0, ...T.signal_scores.map((r) => r.id));
  const m = (mk) => {
    markets.set(mk.id, mk);
    return mk.id;
  };
  const leg = (marketId, k) => ({ marketId, token: `tok-${marketId}-${k}`, side: k % 2 ? 'NO' : 'YES', question: `q${k}` });
  const edge = (id, legs, { counted = true, anchor = true, extra = 0 } = {}) => {
    const p = {
      id,
      family: 'partition',
      eventId: `e-${id}`,
      legs,
      payout: 1,
      shares: 10,
      perShareCost: 0.9,
      gross: 3.2,
      net: counted ? 3 : 0.2,
      tradable: true,
      computedAt: new Date(NOW - 5 * 86_400_000).toISOString(),
      daysToResolution: 2,
      booksSha256: 'b',
      booksUsed: [[{ price: 0.4, size: 9 }]],
    };
    const first = ++seq;
    T.edge_events.push({ seq: first, edge_id: id, kind: 'opened', at: p.computedAt, edge: p });
    for (let i = 0; i < extra; i++) T.edge_events.push({ seq: ++seq, edge_id: id, kind: 'resized', at: p.computedAt, edge: { ...p, shares: 11 + i } });
    if (anchor) T.edge_anchors.push({ edge_id: id, opened_seq: first, per_share_cost: 0.9, shares: 10 });
    return id;
  };
  const cal = (id, marketId, { won = true } = {}) => {
    const p = {
      id,
      kind: 'calibration',
      marketId,
      token: `ct-${id}`,
      side: won ? 'YES' : 'NO',
      shares: 20,
      perShareCost: 0.3,
      perShareFee: 0.01,
      evPerShare: 0.1,
      tradable: true,
      endDate: new Date(NOW - 86_400_000).toISOString(),
      binKey: 'k',
      binsVersion: 'v1',
      bin: { rate: 0.4 },
      booksSha256: 'c',
    };
    if (marketId === undefined) delete p.marketId;
    const first = ++seq;
    T.calibration_events.push({ seq: first, signal_id: id, kind: 'opened', at: p.endDate, signal: p });
    T.calibration_anchors.push({ signal_id: id, opened_seq: first, per_share_cost: 0.3, shares: 20, bins_version: 'v1' });
  };
  const wide = (tag, n, last) => Array.from({ length: n }, (_, k) => leg(m(k === n - 1 && last ? last(`w${tag}-${k}`) : settled(`w${tag}-${k}`, k === 0)), k));
  edge(
    'wide-8-open',
    wide('8o', 8, (id) => ({ id, closed: false })),
  );
  edge('wide-9-final', wide('9', 9));
  edge('wide-20-final', wide('20', 20), { extra: 3 });
  edge('wide-70-void', wide('70v', 70, voidM));
  edge(
    'wide-70-open',
    wide('70o', 70, (id) => ({ id, closed: false })),
  );
  edge('wide-140-final', wide('140', 140));
  edge('partial', [leg(m(settled('p-a', true)), 0), leg(m({ id: 'p-b', closed: false }), 1)]);
  edge('awaiting', [leg(m(settled('aw-a', true)), 0), leg(m(closedUnresolved('aw-b')), 1)]);
  edge('malformed-open', [leg(m({ id: 'mo-a', closed: false }), 0), { token: 'x', side: 'YES', question: 'no id' }]);
  edge('malformed-hole', [leg(m({ id: 'mh-a', closed: false }), 0), null, leg(m(settled('mh-c', true)), 2)]);
  edge('malformed-empty-id', [leg(m(settled('me-a', true)), 0), { marketId: '', token: 'y', side: 'NO' }]);
  edge(SCHEMA_PROBE_EDGE_ID, []);
  edge('no-anchor-settled', [leg(m(settled('na-a', true)), 0), leg(m(settled('na-b', false)), 1)], { anchor: false });
  // inherited exclusion: an anchor-basis pending exclusion; the signal later qualified; its legs are still OPEN
  const inh = edge('inherited-open', [leg(m({ id: 'in-a', closed: false }), 0), leg(m(settled('in-b', true)), 1)], { counted: false });
  T.edge_events.push({ seq: ++seq, edge_id: inh, kind: 'resized', at: 'x', edge: { ...T.edge_events.find((e) => e.edge_id === inh).edge, net: 4 } });
  T.signal_scores.push({
    id: ++sid,
    kind: 'edge',
    signal_id: inh,
    basis: 'anchor',
    event_seq: 1,
    status: 'excluded',
    reason: 'owner',
    legs: [],
    resolution_sha256: 'h',
    pnl: null,
    supersedes: null,
  });
  // a pending exclusion on a signal that has now settled: superseded by its would-be score
  const px = edge('pending-settled', [leg(m(settled('ps-a', true)), 0), leg(m(settled('ps-b', false)), 1)]);
  T.signal_scores.push({
    id: ++sid,
    kind: 'edge',
    signal_id: px,
    basis: 'qualified',
    event_seq: 1,
    status: 'excluded',
    reason: 'bug',
    legs: [],
    resolution_sha256: 'h',
    pnl: null,
    supersedes: null,
  });
  cal('cal-final', m(settled('cf', true)));
  cal('cal-void', m(voidM('cv')));
  cal('cal-open', m({ id: 'co', closed: false }));
  cal('cal-malformed', undefined);
  return { T, markets };
}

async function run(storeOf, T, markets, { now = NOW, clock = () => 0, budgetMs = 50_000, gamma } = {}) {
  const c = fakeDb(T);
  const inserted = [],
    displays = [],
    logs = [],
    asked = [];
  let id = 1000;
  const deps = {
    store: {
      ...storeOf(c),
      insertScores: async (items) => {
        const rows = items.map(toRow);
        inserted.push(...rows);
        return rows.map((r) => ({ id: ++id, kind: r.kind, signal_id: r.signal_id, basis: r.basis, event_seq: r.event_seq, supersedes: r.supersedes }));
      },
      insertDisplays: async (rows) => {
        displays.push(...rows);
        return rows.length;
      },
    },
    ingest: {
      getClosedMarkets:
        gamma ??
        (async (ids) => {
          asked.push(...ids);
          return new Map(ids.filter((x) => markets.has(x)).map((x) => [x, markets.get(x)]));
        }),
    },
    log: (...a) => logs.push(a.join(' ')),
  };
  const summary = await runScore(deps, { now, budgetMs, clock, maxSignals: 2000 });
  // display rows keyed by their score row's natural key (score ids differ with the insert order)
  const idKey = new Map();
  let n = 1000;
  for (const r of inserted) idKey.set(++n, `${r.kind}|${r.signal_id}|${r.basis}|${r.event_seq}|${r.supersedes}`);
  return {
    summary,
    c,
    asked,
    logs,
    rows: inserted.map((r) => JSON.stringify(r)).sort(),
    displays: displays.map((d) => `${idKey.get(d.score_id)} ${JSON.stringify(d.display)}`).sort(),
  };
}

const TALLY = ['status', 'candidates', 'scored', 'voided', 'open', 'awaiting', 'remaining', 'errors', 'exclusionsResolved', 'exclusionsCarried'];
const pick = (s) => Object.fromEntries(TALLY.map((k) => [k, s[k]]));
const lines = (logs) => logs.filter((l) => !l.startsWith('[score] {') && !l.startsWith('[score] aborted')).sort();
const eventBytes = (c) => c.log.filter((l) => /_events$/.test(l.t)).reduce((n, l) => n + l.bytes, 0);

for (const seed of [1, 2, 3, 4]) {
  test(`seed ${seed}: settled-first writes the same signal_scores + display rows, tallies and errors as the whole-log read`, async () => {
    const { T, markets } = withCases(fixture(seed));
    const a = await run(OLD, T, markets);
    const b = await run(NEW, T, markets);
    assert.ok(a.rows.length > 10, `fixture scores too little: ${a.rows.length}`);
    assert.deepEqual(b.rows, a.rows);
    assert.deepEqual(b.displays, a.displays);
    assert.equal(b.displays.length, b.rows.length);
    assert.deepEqual(pick(b.summary), pick(a.summary));
    assert.deepEqual(lines(b.logs), lines(a.logs));
    for (const s of [a.summary, b.summary]) {
      assert.ok(s.voided > 0 && s.exclusionsResolved > 0 && s.exclusionsCarried > 0 && s.errors >= 4 && s.open > 0 && s.awaiting > 0, JSON.stringify(s));
    }
    assert.ok(b.summary.prefilter.skippedOpen > 0 && b.summary.prefilter.deferred === 0, JSON.stringify(b.summary.prefilter));
    // half this fixture's markets are settled (prod: ~10% of unscored signals), so only `less` is asserted here
    assert.ok(eventBytes(b.c) < eventBytes(a.c), `events old ${eventBytes(a.c)} B, new ${eventBytes(b.c)} B`);
    // the same gamma lookups, each id once (the old path re-asks shared ids per slice)
    assert.deepEqual([...new Set(b.asked)].sort(), [...new Set(a.asked)].sort());
    assert.equal(b.asked.length, new Set(b.asked).size);
    // events are read only for chosen signals: never for one whose legs are open (and with no live row)
    const read = new Set(
      b.c.log.filter((l) => /_events$/.test(l.t) && l.desc.some((d) => d[0] === 'gt')).flatMap((l) => l.desc.find((d) => d[0] === 'in' && d[1] !== 'kind')[2]),
    );
    for (const idOpen of ['wide-8-open', 'wide-70-open', 'partial', 'awaiting', 'cal-open']) assert.ok(!read.has(idOpen), idOpen);
    for (const idIn of [
      'wide-9-final',
      'wide-140-final',
      'wide-70-void',
      'malformed-open',
      'malformed-hole',
      'inherited-open',
      SCHEMA_PROBE_EDGE_ID,
      'cal-final',
      'cal-malformed',
    ]) {
      assert.ok(read.has(idIn), idIn);
    }
  });
}

test('the settled-first reads never select a whole payload column, legs or booksUsed; leg windows are bounded', async () => {
  const { T, markets } = withCases(fixture(7));
  const { c } = await run(NEW, T, markets);
  for (const l of c.log.filter((x) => x.op === 'select')) {
    for (const col of wholeColumns(l.cols)) assert.ok(!['edge', 'signal', 'legs', 'books', '*'].includes(col), `${l.t}: ${l.cols}`);
    assert.doesNotMatch(l.cols, /booksUsed/);
  }
  const legReads = c.log.filter((l) => l.t === 'edge_events' && /->>marketId/.test(l.cols));
  assert.ok(legReads.length >= 6, 'windows 8, 8, 16, 32, 64, 64 for the 140-leg edge');
  for (const l of legReads) {
    const ks = [...l.cols.matchAll(/m(\d+):edge->legs->(\d+)->>marketId/g)].map((x) => Number(x[2]));
    assert.ok([LEG_FIRST_WINDOW, 16, 32, LEG_WINDOW].includes(ks.length - 1) && ks.length - 1 <= LEG_WINDOW, l.cols.slice(0, 80));
    assert.ok(l.desc.find((d) => d[0] === 'in' && d[1] === 'seq')[2].length <= 200);
  }
});

test('readUnscoredLegs: leg ids in order for 0..140 legs; malformed rows are null; final signals are not read', async () => {
  const T = { edge_events: [], edge_anchors: [], calibration_events: [], calibration_anchors: [], signal_scores: [] };
  const want = new Map();
  let seq = 0;
  for (const n of [1, 2, 7, 8, 9, 10, 63, 72, 73, 74, 137, 140]) {
    const legs = Array.from({ length: n }, (_, k) => ({ marketId: k % 3 ? `${n}-${k}` : n * 1000 + k, token: 't', side: 'YES' }));
    T.edge_events.push({ seq: ++seq, edge_id: `e${n}`, kind: 'opened', edge: { legs } });
    T.edge_anchors.push({ edge_id: `e${n}`, opened_seq: seq });
    want.set(
      `e${n}`,
      legs.map((l) => String(l.marketId)),
    );
  }
  for (const [id, legs] of [
    ['bad-mid', [{ marketId: 'a', side: 'YES' }, { side: 'NO' }, { marketId: 'c', side: 'NO' }]],
    ['bad-hole', [{ marketId: 'a', side: 'YES' }, null, { marketId: 'c' }]],
    ['bad-at-8', [...Array.from({ length: 8 }, (_, k) => ({ marketId: `x${k}`, side: 'YES' })), { side: 'NO' }]],
    ['empty', []],
    ['final', [{ marketId: 'f', side: 'YES' }]],
  ]) {
    T.edge_events.push({ seq: ++seq, edge_id: id, kind: 'opened', edge: { legs } });
    T.edge_anchors.push({ edge_id: id, opened_seq: seq });
    want.set(id, null);
  }
  T.edge_anchors.push({ edge_id: 'closed-anchor', opened_seq: ++seq });
  T.edge_events.push({ seq, edge_id: 'closed-anchor', kind: 'closed', edge: { legs: [{ marketId: 'z', side: 'YES' }] } });
  want.set('closed-anchor', null); // not an opened/resized event: unknown -> always read (the old path reports it)
  T.calibration_events.push(
    { seq: ++seq, signal_id: 'c1', kind: 'opened', signal: { marketId: 555 } },
    { seq: ++seq, signal_id: 'c2', kind: 'opened', signal: {} },
  );
  T.calibration_anchors.push({ signal_id: 'c1', opened_seq: seq - 1 }, { signal_id: 'c2', opened_seq: seq });
  T.signal_scores.push({
    id: 1,
    kind: 'edge',
    signal_id: 'final',
    basis: 'qualified',
    event_seq: 1,
    status: 'scored',
    legs: [{ marketId: 'f' }],
    pnl: 1,
    supersedes: null,
  });
  const c = fakeDb(T);
  const got = await readUnscoredLegs(await readLiveScores(c), c);
  want.delete('final');
  assert.deepEqual(new Map(got.filter((g) => g.kind === 'edge').map((g) => [g.signalId, g.legIds])), want);
  assert.deepEqual(
    got.filter((g) => g.kind === 'calibration').map((g) => [g.signalId, g.legIds]),
    [
      ['c1', ['555']],
      ['c2', null],
    ],
  );
  // a missing calibration table is "no calibration signals"
  const noCal = fakeDb({ ...T, calibration_events: undefined, calibration_anchors: undefined }, { missing: ['calibration_events', 'calibration_anchors'] });
  assert.equal((await readUnscoredLegs(new Map(), noCal)).filter((g) => g.kind === 'calibration').length, 0);
});

test('chooseSettled: live rows, unknown legs and the probe fixture are always read; open legs skip; unasked ids defer', () => {
  const markets = new Map([
    ['F', settled('F', true)],
    ['V', voidM('V')],
    ['A', closedUnresolved('A')],
  ]);
  const asked = new Set(['F', 'V', 'A', 'O']);
  const live = new Map([['edge|lv|anchor', { id: 1, status: 'excluded', pnl: null, legCount: 0 }]]);
  const legs = [
    { kind: 'edge', signalId: 'fin', legIds: ['F', 'V'] },
    { kind: 'edge', signalId: 'open', legIds: ['F', 'O'] },
    { kind: 'edge', signalId: 'aw', legIds: ['A'] },
    { kind: 'edge', signalId: 'lv', legIds: ['O'] },
    { kind: 'edge', signalId: 'unk', legIds: null },
    { kind: 'edge', signalId: SCHEMA_PROBE_EDGE_ID, legIds: ['O'] },
    { kind: 'calibration', signalId: 'later', legIds: ['N'] },
  ];
  const r = chooseSettled(legs, live, markets, asked, NOW);
  assert.deepEqual([...r.chosen].sort(), ['edge|fin', 'edge|lv', `edge|${SCHEMA_PROBE_EDGE_ID}`, 'edge|unk'].sort());
  assert.deepEqual({ skippedOpen: r.skippedOpen, awaiting: r.awaiting, deferred: r.deferred }, { skippedOpen: 2, awaiting: 1, deferred: 1 });
});

test('prefetch: over budget it stops, defers the rest (counted in remaining, never read), and rotates hourly', async () => {
  const { T, markets } = withCases(fixture(2));
  const ids = new Set();
  for (const e of T.edge_events) for (const l of e.edge.legs ?? []) if (l?.marketId) ids.add(String(l.marketId));
  assert.ok(ids.size > PREFETCH_IDS / 4);
  // the clock jumps past the budget after the first gamma call: one prefetch batch, then stop
  let t = 0;
  let calls = 0;
  const gamma = async (xs) => {
    calls++;
    t = 60_000;
    return new Map(xs.filter((x) => markets.has(x)).map((x) => [x, markets.get(x)]));
  };
  const r = await run(NEW, T, markets, { clock: () => t, budgetMs: 50_000, gamma });
  // PREFETCH_IDS is larger than this fixture: one flush at the end, then the slice loop sees the budget gone
  assert.equal(calls, 1);
  assert.equal(r.summary.status, 'aborted');
  assert.equal(r.summary.reason, 'budget_no_progress');
  // a gamma failure in the prefetch aborts before any event read
  const bad = await run(NEW, T, markets, {
    gamma: async () => {
      throw new Error('gamma 502');
    },
  });
  assert.equal(bad.summary.status, 'aborted');
  assert.match(bad.summary.reason, /getClosedMarkets failed: gamma 502/);
  assert.equal(bad.c.log.filter((l) => /_events$/.test(l.t) && l.desc.some((d) => d[0] === 'gt')).length, 0);
});

test('prefetch deferral: signals whose legs were not asked are deferred, counted in remaining, and their events not read', async () => {
  // 3 signals x 600 legs each: PREFETCH_IDS (1000) is reached after the 2nd signal; the clock is then over budget
  const T = { edge_events: [], edge_anchors: [], calibration_events: [], calibration_anchors: [], signal_scores: [] };
  const markets = new Map();
  for (let s = 0; s < 3; s++) {
    const legs = Array.from({ length: 600 }, (_, k) => {
      const id = `s${s}-${k}`;
      markets.set(id, settled(id, k === 0));
      return { marketId: id, token: `t${s}${k}`, side: 'YES' };
    });
    T.edge_events.push({
      seq: s + 1,
      edge_id: `sig${s}`,
      kind: 'opened',
      edge: { legs, tradable: true, net: 5, shares: 1, perShareCost: 0.5, gross: 6, payout: 1 },
    });
    T.edge_anchors.push({ edge_id: `sig${s}`, opened_seq: s + 1 });
  }
  let t = 0;
  const gamma = async (xs) => {
    t = 60_000;
    return new Map(xs.map((x) => [x, markets.get(x)]));
  };
  const hour0 = Date.parse('2026-12-18T00:00:00Z'); // rotation offset 0 for 3 signals at step 200 (0 * 200 % 3)
  const r = await run(NEW, T, markets, { now: hour0, clock: () => t, budgetMs: 50_000, gamma });
  assert.deepEqual(r.summary.prefilter, { unscored: 3, chosen: 2, skippedOpen: 0, deferred: 1 });
  assert.equal(r.summary.candidates, 3);
  assert.equal(r.summary.remaining, 3); // budget gone before the first slice: nothing processed, the deferred one included
  const read = r.c.log
    .filter((l) => l.t === 'edge_events' && l.desc.some((d) => d[0] === 'gt'))
    .flatMap((l) => l.desc.find((d) => d[0] === 'in' && d[1] !== 'kind')[2]);
  assert.ok(!read.includes('sig2') && read.includes('sig0') && read.includes('sig1'), read.join(','));
  // an hour later the rotation starts elsewhere (200 % 3 = 2): sig2 is asked first
  t = 0;
  const r2 = await run(NEW, T, markets, { now: hour0 + 3_600_000, clock: () => t, budgetMs: 50_000, gamma });
  const read2 = r2.c.log
    .filter((l) => l.t === 'edge_events' && l.desc.some((d) => d[0] === 'gt'))
    .flatMap((l) => l.desc.find((d) => d[0] === 'in' && d[1] !== 'kind')[2]);
  assert.ok(read2.includes('sig2'), read2.join(','));
});
