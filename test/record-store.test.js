// test/record-store.test.js — signal_scores store (lib/record-store.mjs), in-memory supabase fake, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSignalLogs, readLiveScores, insertScores, toRow } from '../lib/record-store.mjs';

// minimal supabase-js fake: select/insert with eq/order/range; per-table insert hooks may return an error
function fake(seed = {}, { onInsert = {}, missing = [], maxRows = 1000 } = {}) {
  const T = { edge_events: [], edge_anchors: [], calibration_events: [], calibration_anchors: [], signal_scores: [], ...seed };
  const log = [];
  let nextId = Math.max(0, ...T.signal_scores.map((r) => r.id));
  // JSON path selects (`alias:col->field`) are projected like PostgREST `->` (jsonb value, null when absent)
  const project = (cols, r) => {
    const o = {};
    for (const raw of cols.split(',').map((x) => x.trim()).filter(Boolean)) {
      const m = /^(?:([\w]+):)?([\w]+)(?:->([\w]+))?$/.exec(raw);
      if (!m) throw new Error(`fake: bad select item ${raw}`);
      const [, alias, col, field] = m;
      o[alias ?? field ?? col] = field ? (r[col]?.[field] ?? null) : r[col];
    }
    return o;
  };
  const from = (t) => {
    const q = { op: 'select', rows: null, filters: [], ord: null, rng: null, lim: null, cols: '*' };
    const b = {
      insert(rows) { q.op = 'insert'; q.rows = rows; return b; },
      select(cols = '*') { q.cols = cols; return b; },
      eq(c, v) { q.filters.push((r) => r[c] === v); return b; },
      in(c, v) { q.filters.push((r) => v.includes(r[c])); return b; },
      gt(c, v) { q.filters.push((r) => r[c] > v); return b; },
      order(c, o) { q.ord = [c, o?.ascending !== false]; return b; },
      range(a, z) { q.rng = [a, z]; return b; },
      limit(n) { q.lim = n; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    function run() {
      log.push({ t, op: q.op, n: q.rows?.length, cols: q.cols });
      if (missing.includes(t)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${t}'` } };
      if (q.op === 'insert') {
        const err = onInsert[t]?.(q.rows, T);
        if (err) return { data: null, error: err };
        for (const r of q.rows) T[t].push({ ...r, id: ++nextId });
        return { data: null, error: null };
      }
      let d = T[t].filter((r) => q.filters.every((f) => f(r)));
      if (q.ord) { const [c, asc] = q.ord; d = [...d].sort((x, y) => (x[c] < y[c] ? -1 : x[c] > y[c] ? 1 : 0) * (asc ? 1 : -1)); }
      if (q.rng) d = d.slice(q.rng[0], q.rng[1] + 1);
      if (q.lim != null) d = d.slice(0, q.lim);
      d = d.slice(0, maxRows);
      if (q.cols.includes('->')) d = d.map((r) => project(q.cols, r));
      return { data: d, error: null };
    }
    return b;
  };
  return { from, T, log };
}

const scored = { status: 'scored', legs: [{ marketId: '1', won: true }], resolutionSha256: 'h1', shares: 10, cost: 9, fees: 0.1,
  paid: 10, pnl: 0.9, ret: 0.098901, promisedMet: true, won: null };
const voided = { status: 'void', reason: 'not_clean_outcome', legs: [{ marketId: '1', won: null }], resolutionSha256: 'h2' };
const item = (signalId, result = scored, extra = {}) => ({ kind: 'edge', signalId, basis: 'qualified', eventSeq: 5, result, ...extra });
const liveRow = (id, signalId, extra = {}) => ({ id, kind: 'edge', signal_id: signalId, basis: 'qualified', event_seq: 5, status: 'scored',
  reason: null, legs: [{}], resolution_sha256: 'h', pnl: 1, supersedes: null, ...extra });

test('toRow: scored result -> snake_case columns, money carried', () => {
  assert.deepEqual(toRow(item('a')), {
    kind: 'edge', signal_id: 'a', basis: 'qualified', event_seq: 5, status: 'scored', reason: null,
    legs: scored.legs, resolution_sha256: 'h1', shares: 10, cost: 9, fees: 0.1, paid: 10, pnl: 0.9, ret: 0.098901,
    promised_met: true, won: null, supersedes: null,
  });
});

test('toRow: void result -> money null, reason = void reason', () => {
  const r = toRow(item('a', voided));
  assert.equal(r.status, 'void');
  assert.equal(r.reason, 'not_clean_outcome');
  assert.equal(r.resolution_sha256, 'h2');
  for (const k of ['shares', 'cost', 'fees', 'paid', 'pnl', 'ret', 'promised_met', 'won']) assert.equal(r[k], null, k);
});

test('toRow: exclusion supersede keeps status/reason and carries money', () => {
  const r = toRow(item('a', scored, { status: 'excluded', reason: 'owner: wash', supersedes: 7 }));
  assert.equal(r.status, 'excluded');
  assert.equal(r.reason, 'owner: wash');
  assert.equal(r.supersedes, 7);
  assert.equal(r.pnl, 0.9);
});

test('readSignalLogs: groups by id, events sorted by seq, anchors attached, payload column mapped', async () => {
  const c = fake({
    edge_events: [
      { seq: 9, edge_id: 'a', kind: 'resized', edge: { net: 3 } },
      { seq: 2, edge_id: 'a', kind: 'opened', edge: { net: 1 } },
      { seq: 4, edge_id: 'b', kind: 'opened', edge: { net: 2 } },
      { seq: 10, edge_id: 'a', kind: 'closed', edge: { net: 4 } },
    ],
    edge_anchors: [{ edge_id: 'a', opened_seq: 2 }],
    calibration_events: [{ seq: 3, signal_id: 's', kind: 'opened', signal: { shares: 1 } }],
    calibration_anchors: [{ signal_id: 's', opened_seq: 3 }],
  });
  const logs = await readSignalLogs(c);
  const by = new Map(logs.map((l) => [`${l.kind}|${l.signalId}`, l]));
  assert.equal(logs.length, 3);
  assert.deepEqual(by.get('edge|a').events, [{ seq: 2, kind: 'opened', payload: { net: 1 } }, { seq: 9, kind: 'resized', payload: { net: 3 } }]);
  assert.equal(by.get('edge|a').anchorSeq, 2);
  assert.equal(by.get('edge|b').anchorSeq, null);
  assert.deepEqual(by.get('calibration|s'), { kind: 'calibration', signalId: 's', events: [{ seq: 3, kind: 'opened', payload: { shares: 1 } }], anchorSeq: 3 });
});

test('readSignalLogs: pages past the 1,000-row cap', async () => {
  const ev = Array.from({ length: 2500 }, (_, i) => ({ seq: i + 1, edge_id: `e${i % 7}`, kind: 'resized', edge: {} }));
  const logs = await readSignalLogs(fake({ edge_events: ev }));
  assert.equal(logs.reduce((n, l) => n + l.events.length, 0), 2500);
});

test('readSignalLogs: missing calibration tables -> edge entries only', async () => {
  const c = fake({ edge_events: [{ seq: 1, edge_id: 'a', kind: 'opened', edge: {} }] }, { missing: ['calibration_events', 'calibration_anchors'] });
  const logs = await readSignalLogs(c);
  assert.deepEqual(logs.map((l) => l.kind), ['edge']);
});

test('readSignalLogs: missing edge table throws', async () => {
  await assert.rejects(readSignalLogs(fake({}, { missing: ['edge_events'] })), /edge_events/);
});

test('readLiveScores: chain tail per key with id, status, pnl, reason, legCount', async () => {
  const c = fake({ signal_scores: [
    liveRow(1, 'a'),
    liveRow(2, 'a', { status: 'excluded', reason: 'r', supersedes: 1, pnl: null, legs: [] }),
    liveRow(3, 'b', { basis: 'anchor', status: 'void', pnl: null }),
  ] });
  const live = await readLiveScores(c);
  assert.equal(live.size, 2);
  assert.deepEqual(live.get('edge|a|qualified'), { id: 2, status: 'excluded', pnl: null, reason: 'r', legCount: 0 });
  assert.deepEqual(live.get('edge|b|anchor'), { id: 3, status: 'void', pnl: null, reason: null, legCount: 1 });
});

test('insertScores: inserts in chunks of 200 and confirms', async () => {
  const c = fake();
  await insertScores(Array.from({ length: 450 }, (_, i) => item(`s${i}`)), c);
  assert.equal(c.T.signal_scores.length, 450);
  assert.deepEqual(c.log.filter((l) => l.op === 'insert').map((l) => l.n), [200, 200, 50]);
});

test('insertScores: empty input is a no-op', async () => {
  const c = fake();
  await insertScores([], c);
  assert.equal(c.log.length, 0);
});

test('insertScores: 23505 with an existing live row for the key -> no throw (another run won), others still written', async () => {
  const c = fake({ signal_scores: [liveRow(1, 'a'), liveRow(2, 'b')] }, { onInsert: { signal_scores: (rows, T) => (
    rows.some((r) => r.supersedes == null && T.signal_scores.some((x) => x.supersedes == null && x.kind === r.kind && x.signal_id === r.signal_id && x.basis === r.basis))
      ? { code: '23505', message: 'duplicate key value violates unique constraint "signal_scores_one_original"' } : null) } });
  await insertScores([item('a'), item('b'), item('c')], c);
  assert.equal(c.T.signal_scores.length, 3);
  assert.ok(c.T.signal_scores.some((r) => r.signal_id === 'c'));
  // two conflicting rows -> ONE live re-read for both, plus the final confirm
  assert.equal(c.log.filter((l) => l.t === 'signal_scores' && l.op === 'select').length, 2);
});

test('insertScores: 23505 without a live row for the key -> throws', async () => {
  const c = fake({}, { onInsert: { signal_scores: () => ({ code: '23505', message: 'duplicate key' }) } });
  await assert.rejects(insertScores([item('a')], c), /23505|duplicate|edge\|a\|qualified/);
});

test('insertScores: other insert error -> throws', async () => {
  const c = fake({}, { onInsert: { signal_scores: () => ({ code: '42501', message: 'permission denied' }) } });
  await assert.rejects(insertScores([item('a')], c), /permission denied/);
});

test('insertScores: confirm re-read missing a key -> throws (silent no-op insert)', async () => {
  // insert "succeeds" but writes nothing
  const c = fake({}, { onInsert: { signal_scores: (rows, T) => { T.__drop = true; return null; } } });
  const orig = c.from;
  c.from = (t) => {
    const b = orig(t);
    const ins = b.insert;
    b.insert = (rows) => ins.call(b, []);
    return b;
  };
  await assert.rejects(insertScores([item('a')], c), /edge\|a\|qualified/);
});

test('insertScores: superseding row confirmed when the key tail is no longer the superseded id', async () => {
  const c = fake({ signal_scores: [liveRow(1, 'a', { status: 'excluded', pnl: null, legs: [] })] });
  await insertScores([item('a', scored, { status: 'excluded', reason: 'r', supersedes: 1 })], c);
  assert.equal(c.T.signal_scores.length, 2);
  assert.equal(c.T.signal_scores[1].supersedes, 1);
});

// ---- F4: readSignalLogs selects only the payload fields the record needs (never booksUsed) ----
import { EDGE_PAYLOAD_FIELDS, CAL_PAYLOAD_FIELDS } from '../lib/record-store.mjs';
import { scoreSignal } from '../core/record/score.js';
import { isDue } from '../lib/score-run.mjs';
import { rowLabel } from '../lib/record-format.mjs';

const fullEdge = {
  id: 'a', family: 'partition', eventId: 'ev1', eventSlug: 'ev-1', eventTitle: 'Who wins?',
  legs: [{ marketId: 'm1', token: 'y1', side: 'YES', question: 'A?' }, { marketId: 'm2', token: 'n2', side: 'NO', question: 'B?' }],
  payout: 1, maxLevels: 2, shares: 10, perShareCost: 0.9, gross: 5.1, net: 5, netPerShare: 0.5, annualized: null,
  daysToResolution: 3.5, minOrderShares: null, tradable: true, reason: null, booksSha256: 'b'.repeat(64),
  booksUsed: [[{ price: 0.4, size: 100 }]], computedAt: '2026-12-01T00:00:00.000Z',
};
const fullCal = {
  id: 's', kind: 'calibration', marketId: 'm1', eventId: null, question: 'Q?', slug: 'q', side: 'YES', token: 'y1',
  category: 'sports', band: 'b', horizon: 'h', binKey: 'k', binsVersion: 'v1',
  bin: { n: 10, k: 3, rate: 0.3, lo: 0.1, hi: 0.5, meanPrice: 0.2, direction: null }, ask: 0.2, impliedYes: 0.2,
  shares: 10, perShareCost: 0.2, perShareFee: 0.01, evPerShare: 0.15, netPerShare: 0.15, edgeAtBound: 0.01, daysToEnd: 2,
  endDate: '2026-12-03T00:00:00.000Z', minOrderShares: null, tradable: true, reason: null, feeInfo: null,
  booksSha256: 'c'.repeat(64), booksUsed: [[{ price: 0.2, size: 50 }]], computedAt: '2026-12-01T00:00:00.000Z',
};
const markets = new Map([
  ['m1', { id: 'm1', closed: true, umaResolutionStatus: 'resolved', outcomes: '["Yes","No"]', outcomePrices: '["1","0"]', closedTime: '2026-12-02 00:00:00+00' }],
  ['m2', { id: 'm2', closed: true, umaResolutionStatus: 'resolved', outcomes: '["Yes","No"]', outcomePrices: '["1","0"]', closedTime: '2026-12-02 00:00:00+00' }],
]);

test('F4: event selects use JSON path aliases, never booksUsed / books / the whole payload column', async () => {
  const c = fake({ edge_events: [{ seq: 1, edge_id: 'a', kind: 'opened', edge: fullEdge }],
    calibration_events: [{ seq: 2, signal_id: 's', kind: 'opened', signal: fullCal }] });
  await readSignalLogs(c);
  const sel = c.log.filter((l) => l.t === 'edge_events' || l.t === 'calibration_events').map((l) => l.cols);
  assert.equal(sel.length, 2);
  for (const cols of sel) {
    assert.doesNotMatch(cols, /booksUsed|books\b/);
    const items = cols.split(',').map((x) => x.trim());
    assert.ok(!items.includes('edge') && !items.includes('signal') && !items.includes('*'), cols);
    assert.ok(items.every((x) => /^(seq|edge_id|signal_id|kind|p_\w+:(edge|signal)->\w+)$/.test(x)), cols);
  }
  assert.ok(!EDGE_PAYLOAD_FIELDS.includes('booksUsed') && !CAL_PAYLOAD_FIELDS.includes('booksUsed'));
});

test('F4: rebuilt payload round-trips through scoreSignal, isDue and rowLabel; booksUsed is gone', async () => {
  const c = fake({ edge_events: [{ seq: 1, edge_id: 'a', kind: 'opened', edge: fullEdge }],
    calibration_events: [{ seq: 2, signal_id: 's', kind: 'opened', signal: fullCal }] });
  const logs = await readSignalLogs(c);
  const pe = logs.find((l) => l.kind === 'edge').events[0].payload;
  const pc = logs.find((l) => l.kind === 'calibration').events[0].payload;
  assert.equal(pe.booksUsed, undefined);
  assert.equal(pc.booksUsed, undefined);
  assert.deepEqual(scoreSignal('edge', pe, markets), scoreSignal('edge', fullEdge, markets));
  assert.deepEqual(scoreSignal('calibration', pc, markets), scoreSignal('calibration', fullCal, markets));
  const now = Date.parse('2026-12-02T12:00:00Z');
  assert.equal(isDue('edge', pe, now), isDue('edge', fullEdge, now));
  assert.equal(isDue('calibration', pc, now), isDue('calibration', fullCal, now));
  assert.equal(rowLabel('edge', pe), rowLabel('edge', fullEdge));
  assert.equal(rowLabel('calibration', pc), rowLabel('calibration', fullCal));
  assert.deepEqual(pc.bin, fullCal.bin);
  assert.equal(pc.kind, 'calibration');
  assert.equal(pe.booksSha256, fullEdge.booksSha256);
  // every rebuilt field equals the original (absent / null fields are omitted)
  for (const [k, v] of Object.entries(pe)) assert.deepEqual(v, fullEdge[k], k);
  for (const [k, v] of Object.entries(pc)) assert.deepEqual(v, fullCal[k], k);
});

// ---- readUnscoredSignalLogs: the hourly scorer reads only signals without a final (legs-bearing) live row ----
import { readUnscoredSignalLogs, finalSignalIds } from '../lib/record-store.mjs';
import { selectCandidates } from '../lib/score-run.mjs';

const edgeEv = (seq, id, extra = {}) => ({ seq, edge_id: id, kind: 'opened', edge: { ...fullEdge, id, ...extra } });
const anchor = (id, seq) => ({ edge_id: id, opened_seq: seq });

test('finalSignalIds: legs-bearing live rows are final; pending exclusions (no legs) are not', () => {
  const live = new Map([
    ['edge|a|qualified', { id: 1, status: 'scored', pnl: 1, reason: null, legCount: 2 }],
    ['edge|b|anchor', { id: 2, status: 'void', pnl: null, reason: 'not_clean_outcome', legCount: 1 }],
    ['edge|c|anchor', { id: 3, status: 'excluded', pnl: null, reason: 'r', legCount: 0 }],
    ['calibration|d|anchor', { id: 4, status: 'excluded', pnl: 2, reason: 'r', legCount: 1 }],
  ]);
  assert.deepEqual([...finalSignalIds(live)].sort(), ['calibration|d', 'edge|a', 'edge|b']);
});

test('readUnscoredSignalLogs: skips final signals, keeps unscored and pending-exclusion ones', async () => {
  const c = fake({
    edge_events: [edgeEv(1, 'a'), edgeEv(2, 'b'), edgeEv(3, 'c'), { ...edgeEv(4, 'b'), kind: 'resized' }],
    edge_anchors: [anchor('a', 1), anchor('b', 2), anchor('c', 3)],
  });
  const live = new Map([
    ['edge|a|qualified', { id: 1, status: 'scored', pnl: 1, reason: null, legCount: 2 }],
    ['edge|c|anchor', { id: 2, status: 'excluded', pnl: null, reason: 'r', legCount: 0 }],
  ]);
  const logs = await readUnscoredSignalLogs(live, c);
  assert.deepEqual(logs.map((l) => l.signalId).sort(), ['b', 'c']);
  const b = logs.find((l) => l.signalId === 'b');
  assert.equal(b.anchorSeq, 2);
  assert.deepEqual(b.events.map((e) => e.seq), [2, 4]);
  // event reads name only unscored ids
  assert.ok(c.log.filter((l) => l.t === 'edge_events').every((l) => l.op === 'select'));
});

test('readUnscoredSignalLogs: same candidates as the full read for every anchored signal', async () => {
  const seed = {
    edge_events: [edgeEv(1, 'a'), edgeEv(2, 'b', { tradable: false }), edgeEv(3, 'c'), edgeEv(5, 'b'), edgeEv(6, 'd', { tradable: false })],
    edge_anchors: [anchor('a', 1), anchor('b', 2), anchor('c', 3), anchor('d', 6)],
    calibration_events: [{ seq: 7, signal_id: 's', kind: 'opened', signal: fullCal }, { seq: 8, signal_id: 't', kind: 'opened', signal: fullCal }],
    calibration_anchors: [{ signal_id: 's', opened_seq: 7 }, { signal_id: 't', opened_seq: 8 }],
  };
  const live = new Map([
    ['edge|a|qualified', { id: 1, status: 'scored', pnl: 1, reason: null, legCount: 2 }],
    ['edge|d|anchor', { id: 2, status: 'excluded', pnl: null, reason: 'r', legCount: 0 }],
    ['calibration|s|qualified', { id: 3, status: 'void', pnl: null, reason: 'x', legCount: 1 }],
  ]);
  const full = selectCandidates(await readSignalLogs(fake(structuredClone(seed))), live);
  const part = selectCandidates(await readUnscoredSignalLogs(live, fake(structuredClone(seed))), live);
  const key = (x) => `${x.kind}|${x.signalId}|${x.basis}`;
  assert.deepEqual(part.candidates.map(key).sort(), full.candidates.map(key).sort());
  assert.deepEqual(part.candidates.map(key).sort(), ['calibration|t|qualified', 'edge|b|qualified', 'edge|c|qualified', 'edge|d|anchor']);
  assert.equal(part.errors, full.errors);
});

test('readUnscoredSignalLogs: event reads go in id chunks of <= 200 and page past 1,000 rows', async () => {
  const ids = Array.from({ length: 450 }, (_, i) => `e${i}`);
  const ev = [];
  let seq = 0;
  for (const id of ids) { ev.push(edgeEv(++seq, id)); if (id === 'e0') for (let k = 0; k < 1200; k++) ev.push({ ...edgeEv(++seq, id), kind: 'resized' }); }
  const c = fake({ edge_events: ev, edge_anchors: ids.map((id, i) => anchor(id, i === 0 ? 1 : 1201 + i + 1)) });
  const ins = [];
  const orig = c.from;
  c.from = (t) => { const b = orig(t); const inn = b.in; b.in = (col, v) => { if (t === 'edge_events' && col === 'edge_id') ins.push(v.length); return inn(col, v); }; return b; };
  const logs = await readUnscoredSignalLogs(new Map(), c);
  assert.equal(logs.length, 450);
  assert.equal(logs.find((l) => l.signalId === 'e0').events.length, 1201);
  assert.ok(ins.length >= 3 && ins.every((n) => n <= 200), String(ins));
});

test('readUnscoredSignalLogs: an anchor-less signal is not read (the verify-scores gate still sees it)', async () => {
  const c = fake({ edge_events: [edgeEv(1, 'a'), edgeEv(2, 'orphan')], edge_anchors: [anchor('a', 1)] });
  const logs = await readUnscoredSignalLogs(new Map(), c);
  assert.deepEqual(logs.map((l) => l.signalId), ['a']);
});

test('readUnscoredSignalLogs: missing calibration tables -> edges only; missing edge anchors throws', async () => {
  const c = fake({ edge_events: [edgeEv(1, 'a')], edge_anchors: [anchor('a', 1)] }, { missing: ['calibration_events', 'calibration_anchors'] });
  assert.deepEqual((await readUnscoredSignalLogs(new Map(), c)).map((l) => l.kind), ['edge']);
  await assert.rejects(readUnscoredSignalLogs(new Map(), fake({}, { missing: ['edge_anchors'] })), /edge_anchors/);
});
