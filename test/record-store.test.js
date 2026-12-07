// test/record-store.test.js — signal_scores store (lib/record-store.mjs), in-memory supabase fake, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSignalLogs, readLiveScores, insertScores, toRow } from '../lib/record-store.mjs';

// minimal supabase-js fake: select/insert with eq/order/range; per-table insert hooks may return an error
function fake(seed = {}, { onInsert = {}, missing = [], maxRows = 1000 } = {}) {
  const T = { edge_events: [], edge_anchors: [], calibration_events: [], calibration_anchors: [], signal_scores: [], ...seed };
  const log = [];
  let nextId = Math.max(0, ...T.signal_scores.map((r) => r.id));
  const from = (t) => {
    const q = { op: 'select', rows: null, filters: [], ord: null, rng: null };
    const b = {
      insert(rows) { q.op = 'insert'; q.rows = rows; return b; },
      select() { return b; },
      eq(c, v) { q.filters.push((r) => r[c] === v); return b; },
      in(c, v) { q.filters.push((r) => v.includes(r[c])); return b; },
      order(c, o) { q.ord = [c, o?.ascending !== false]; return b; },
      range(a, z) { q.rng = [a, z]; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    function run() {
      log.push({ t, op: q.op, n: q.rows?.length });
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
      return { data: d.slice(0, maxRows), error: null };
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
      { seq: 9, edge_id: 'a', kind: 'resized', edge: { x: 3 } },
      { seq: 2, edge_id: 'a', kind: 'opened', edge: { x: 1 } },
      { seq: 4, edge_id: 'b', kind: 'opened', edge: { x: 2 } },
      { seq: 10, edge_id: 'a', kind: 'closed', edge: { x: 4 } },
    ],
    edge_anchors: [{ edge_id: 'a', opened_seq: 2 }],
    calibration_events: [{ seq: 3, signal_id: 's', kind: 'opened', signal: { y: 1 } }],
    calibration_anchors: [{ signal_id: 's', opened_seq: 3 }],
  });
  const logs = await readSignalLogs(c);
  const by = new Map(logs.map((l) => [`${l.kind}|${l.signalId}`, l]));
  assert.equal(logs.length, 3);
  assert.deepEqual(by.get('edge|a').events, [{ seq: 2, kind: 'opened', payload: { x: 1 } }, { seq: 9, kind: 'resized', payload: { x: 3 } }]);
  assert.equal(by.get('edge|a').anchorSeq, 2);
  assert.equal(by.get('edge|b').anchorSeq, null);
  assert.deepEqual(by.get('calibration|s'), { kind: 'calibration', signalId: 's', events: [{ seq: 3, kind: 'opened', payload: { y: 1 } }], anchorSeq: 3 });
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
