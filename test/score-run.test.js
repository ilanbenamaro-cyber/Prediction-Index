// test/score-run.test.js — scoring runner (lib/score-run.mjs), fake store + gamma, no network, no env.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runScore } from '../lib/score-run.mjs';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const DAY = 86_400_000;
// edge payload: 2 legs, YES on m1 + NO on m2, promised payout 1
const edgePayload = (extra = {}) => ({ id: 'e', tradable: true, net: 5, shares: 10, perShareCost: 0.9, gross: 5.1, payout: 1,
  legs: [{ marketId: 'm1', token: 'y1', side: 'YES' }, { marketId: 'm2', token: 'n2', side: 'NO' }], ...extra });
const final = (id, prices) => ({ id, closed: true, umaResolutionStatus: 'resolved', outcomes: '["Yes","No"]', outcomePrices: prices, closedTime: '2026-12-01 00:00:00+00' });
const bothFinal = () => new Map([['m1', final('m1', '["1","0"]')], ['m2', final('m2', '["1","0"]')]]);
const log = (signalId, events, anchorSeq = null, kind = 'edge') => ({ kind, signalId, events, anchorSeq });
const ev = (seq, payload, kind = 'opened') => ({ seq, kind, payload });

function mk({ logs = [], live = new Map(), markets = bothFinal, closedImpl, insertImpl, clock } = {}) {
  const calls = { closed: [], insert: [], logs: [] };
  const deps = {
    store: {
      readUnscoredSignalLogs: async () => logs,
      readLiveScores: async () => live,
      insertScores: insertImpl ?? (async (rows) => { calls.insert.push(rows); }),
    },
    ingest: { getClosedMarkets: closedImpl ?? (async (ids) => { calls.closed.push(ids); return markets(); }) },
    log: (...a) => calls.logs.push(a),
  };
  return { deps, calls, opts: (o = {}) => ({ now: NOW, budgetMs: 50_000, ...(clock ? { clock } : {}), ...o }) };
}

test('counted edge with both legs final -> one qualified row', async () => {
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)] });
  const r = await runScore(deps, opts());
  assert.equal(r.status, 'complete');
  assert.equal(r.candidates, 1);
  assert.equal(r.scored, 1);
  assert.equal(r.remaining, 0);
  assert.equal(calls.insert.length, 1);
  assert.equal(calls.insert[0].length, 1);
  const row = calls.insert[0][0];
  assert.equal(row.basis, 'qualified');
  assert.equal(row.eventSeq, 3);
  assert.equal(row.signalId, 'a');
  assert.equal(row.result.status, 'scored');
});

test('lower seq wins among duplicate opened events even if delivered out of order', async () => {
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(8, edgePayload({ shares: 20 })), ev(4, edgePayload())], 4)] });
  await runScore(deps, opts());
  assert.equal(calls.insert[0][0].eventSeq, 4);
  assert.equal(calls.insert[0][0].result.shares, 10);
});

test('never-counted edge -> one anchor row from the anchor event', async () => {
  const p = edgePayload({ tradable: false });
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, p), ev(5, p, 'resized')], 3)] });
  const r = await runScore(deps, opts());
  assert.equal(r.scored, 1);
  assert.equal(calls.insert[0][0].basis, 'anchor');
  assert.equal(calls.insert[0][0].eventSeq, 3);
});

test('not counted and no anchor -> no candidate, counted as an error (D20)', async () => {
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload({ tradable: false }))], null)] });
  const r = await runScore(deps, opts());
  assert.equal(r.candidates, 0);
  assert.equal(r.errors, 1);
  assert.equal(calls.closed.length, 0);
  assert.equal(calls.insert.length, 0);
});

test('already-live key skipped', async () => {
  const live = new Map([['edge|a|qualified', { id: 1, status: 'scored', pnl: 1, reason: null, legCount: 2 }]]);
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], live });
  const r = await runScore(deps, opts());
  assert.equal(r.candidates, 0);
  assert.equal(calls.insert.length, 0);
  assert.equal(calls.closed.length, 0);
});

test('one leg absent -> open, no row; awaiting counted only after 7 days closed-unsettled', async () => {
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], markets: () => new Map([['m1', final('m1', '["1","0"]')]]) });
  const r = await runScore(deps, opts());
  assert.equal(r.open, 1);
  assert.equal(r.awaiting, 0);
  assert.equal(r.scored, 0);
  assert.equal(calls.insert.length, 0);

  const stuck = { id: 'm2', closed: true, umaResolutionStatus: 'proposed', closedTime: new Date(NOW - 8 * DAY).toISOString() };
  const b = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], markets: () => new Map([['m1', final('m1', '["1","0"]')], ['m2', stuck]]) });
  const r2 = await runScore(b.deps, b.opts());
  assert.equal(r2.open, 1);
  assert.equal(r2.awaiting, 1);
});

test('void result -> void row, counted as voided', async () => {
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)],
    markets: () => new Map([['m1', final('m1', '["0.5","0.5"]')], ['m2', final('m2', '["1","0"]')]]) });
  const r = await runScore(deps, opts());
  assert.equal(r.voided, 1);
  assert.equal(calls.insert[0][0].result.status, 'void');
});

test('leg market ids deduplicated across signals before getClosedMarkets', async () => {
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3), log('b', [ev(4, edgePayload())], 4)] });
  await runScore(deps, opts());
  assert.equal(calls.closed.length, 1);
  assert.deepEqual([...calls.closed[0]].sort(), ['m1', 'm2']);
});

test('calibration signal scored from its single leg', async () => {
  const sig = { kind: 'calibration', tradable: true, evPerShare: 0.2, shares: 10, perShareCost: 0.5, perShareFee: 0.01, marketId: 'm1', token: 'y1', side: 'YES' };
  const { deps, calls, opts } = mk({ logs: [log('s', [ev(2, sig)], 2, 'calibration')] });
  const r = await runScore(deps, opts());
  assert.equal(r.scored, 1);
  assert.equal(calls.insert[0][0].kind, 'calibration');
  assert.equal(calls.insert[0][0].result.won, true);
});

test('gamma throws -> aborted, insertScores not called', async () => {
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], closedImpl: async () => { throw new Error('gamma 502'); } });
  const r = await runScore(deps, opts());
  assert.equal(r.status, 'aborted');
  assert.match(r.reason, /gamma 502/);
  assert.equal(calls.insert.length, 0);
});

test('DB read error -> aborted', async () => {
  const { deps, opts } = mk();
  deps.store.readLiveScores = async () => { throw new Error('db down'); };
  const r = await runScore(deps, opts());
  assert.equal(r.status, 'aborted');
  assert.match(r.reason, /db down/);
});

test('insert error -> aborted', async () => {
  const { deps, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], insertImpl: async () => { throw new Error('23505 lost'); } });
  const r = await runScore(deps, opts());
  assert.equal(r.status, 'aborted');
  assert.match(r.reason, /23505 lost/);
});

test('maxSignals: 1 with 2 candidates -> remaining 1, complete', async () => {
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3), log('b', [ev(4, edgePayload())], 4)] });
  const r = await runScore(deps, opts({ maxSignals: 1 }));
  assert.equal(r.status, 'complete');
  assert.equal(r.candidates, 2);
  assert.equal(r.remaining, 1);
  assert.equal(calls.insert[0].length, 1);
});

test('over budget before any slice -> aborted budget_no_progress, nothing fetched or written', async () => {
  let n = 0;
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], clock: () => (n++ === 0 ? 0 : 60_000) });
  const r = await runScore(deps, opts());
  assert.equal(r.status, 'aborted');
  assert.equal(r.reason, 'budget_no_progress');
  assert.equal(r.remaining, 1);
  assert.equal(calls.closed.length, 0);
  assert.equal(calls.insert.length, 0);
});

test('slices of 200: each slice fetches+inserts; over budget after one slice -> complete with progress kept', async () => {
  const logs = Array.from({ length: 450 }, (_, i) => log(`s${i}`, [ev(i + 1, edgePayload())], i + 1));
  let t = 0;
  // clock: t0 = 0; budget checks read the clock; after the first slice's insert, jump past the budget
  const { deps, calls, opts } = mk({ logs, clock: () => t });
  const ins = deps.store.insertScores;
  deps.store.insertScores = async (rows) => { await ins(rows); t = 60_000; };
  const r = await runScore(deps, opts());
  assert.equal(r.status, 'complete');
  assert.equal(calls.closed.length, 1);
  assert.equal(calls.insert.length, 1);
  assert.equal(calls.insert[0].length, 200);
  assert.equal(r.scored, 200);
  assert.equal(r.remaining, 250);
});

test('slices of 200 within budget: 450 candidates -> 3 fetches, 3 inserts, all scored', async () => {
  const logs = Array.from({ length: 450 }, (_, i) => log(`s${i}`, [ev(i + 1, edgePayload())], i + 1));
  const { deps, calls, opts } = mk({ logs });
  const r = await runScore(deps, opts());
  assert.equal(r.status, 'complete');
  assert.deepEqual(calls.insert.map((x) => x.length), [200, 200, 50]);
  assert.equal(calls.closed.length, 3);
  assert.equal(r.scored, 450);
  assert.equal(r.remaining, 0);
});

test('rotation: permanently-open first candidate does not starve the rest across hourly runs', async () => {
  const openEdge = edgePayload({ legs: [{ marketId: 'never', token: 't', side: 'YES' }] });
  const logs = [log('stuck', [ev(1, openEdge)], 1), log('b', [ev(2, edgePayload())], 2), log('c', [ev(3, edgePayload())], 3)];
  const live = new Map();
  // the candidate set shrinks as rows land (modulus changes), so allow a few hours; without rotation never
  const seen = [];
  for (let h = 0; h < 6; h++) {
    const { deps, calls, opts } = mk({ logs, live });
    const r = await runScore(deps, opts({ maxSignals: 1, now: NOW + h * 3_600_000 }));
    seen.push(r.remaining);
    for (const row of calls.insert.flat()) live.set(`edge|${row.signalId}|${row.basis}`, { id: 1, status: 'scored', pnl: 1, reason: null, legCount: 2 });
  }
  assert.ok(live.has('edge|c|qualified'), `third candidate scored within 6 hourly runs (remaining per run: ${seen})`);
  assert.ok(live.has('edge|b|qualified'));
});

test('null leg marketId -> counted as error, not open', async () => {
  const bad = edgePayload({ legs: [{ marketId: null, token: 't', side: 'YES' }, { marketId: 'm2', token: 'n2', side: 'NO' }] });
  const { deps, calls, opts } = mk({ logs: [log('bad', [ev(2, bad)], 2)] });
  const r = await runScore(deps, opts());
  assert.equal(r.errors, 1);
  assert.equal(r.open, 0);
  assert.equal(calls.closed.length, 0);
});

test('R3: live pre-resolution exclusion -> superseding excluded row carrying the score', async () => {
  const live = new Map([['edge|a|qualified', { id: 7, status: 'excluded', pnl: null, reason: 'owner: wash', legCount: 0 }]]);
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], live });
  const r = await runScore(deps, opts());
  assert.equal(r.candidates, 1);
  assert.equal(r.exclusionsResolved, 1);
  const row = calls.insert[0][0];
  assert.equal(row.status, 'excluded');
  assert.equal(row.reason, 'owner: wash');
  assert.equal(row.supersedes, 7);
  assert.equal(row.result.status, 'scored');
});

test('R3: exclusion already carrying resolved legs (void, pnl null) is not re-superseded', async () => {
  const live = new Map([['edge|a|qualified', { id: 8, status: 'excluded', pnl: null, reason: 'r', legCount: 2 }]]);
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], live });
  const r = await runScore(deps, opts());
  assert.equal(r.candidates, 0);
  assert.equal(calls.insert.length, 0);
});

test('R3: exclusion with open legs -> no row yet', async () => {
  const live = new Map([['edge|a|qualified', { id: 7, status: 'excluded', pnl: null, reason: 'r', legCount: 0 }]]);
  const { deps, calls, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], live, markets: () => new Map() });
  const r = await runScore(deps, opts());
  assert.equal(r.open, 1);
  assert.equal(calls.insert.length, 0);
});

test('a malformed payload is counted in errors, others still scored', async () => {
  const { deps, calls, opts } = mk({ logs: [log('bad', [ev(2, { tradable: true, net: 5 })], 2), log('a', [ev(3, edgePayload())], 3)] });
  const r = await runScore(deps, opts());
  assert.equal(r.status, 'complete');
  assert.equal(r.errors, 1);
  assert.equal(r.scored, 1);
  assert.equal(calls.insert[0].length, 1); // valid rows still written when errors > 0
});

// ---- final-review fix wave ----
import { selectCandidates, isDue } from '../lib/score-run.mjs';
import { EMPTY_LEGS_SHA256 } from '../lib/record-supersede.mjs';

test('F1: anchor-basis exclusion carries to the qualified row once the signal qualifies (settled -> would-be numbers)', async () => {
  const live = new Map([['edge|a|anchor', { id: 4, status: 'excluded', pnl: 0.5, reason: 'owner: wash', legCount: 2 }]]);
  const logs = [log('a', [ev(3, edgePayload({ tradable: false })), ev(6, edgePayload(), 'resized')], 3)];
  const { deps, calls, opts } = mk({ logs, live });
  const r = await runScore(deps, opts());
  assert.equal(r.scored, 0);
  assert.equal(r.exclusionsCarried, 1);
  const row = calls.insert[0][0];
  assert.equal(row.basis, 'qualified');
  assert.equal(row.eventSeq, 6);
  assert.equal(row.status, 'excluded');
  assert.equal(row.reason, 'owner: wash');
  assert.equal(row.supersedes ?? null, null); // a different key: nothing to supersede
  assert.equal(row.result.status, 'scored'); // honest would-be P&L kept
});

test('F1: anchor-basis exclusion + qualified legs still open -> pre-resolution excluded row written now', async () => {
  const live = new Map([['edge|a|anchor', { id: 4, status: 'excluded', pnl: null, reason: 'owner: wash', legCount: 0 }]]);
  const logs = [log('a', [ev(3, edgePayload({ tradable: false })), ev(6, edgePayload(), 'resized')], 3)];
  const { deps, calls, opts } = mk({ logs, live, markets: () => new Map() });
  const r = await runScore(deps, opts());
  assert.equal(r.open, 0);
  assert.equal(r.exclusionsCarried, 1);
  const row = calls.insert[0][0];
  assert.equal(row.basis, 'qualified');
  assert.equal(row.status, 'excluded');
  assert.equal(row.reason, 'owner: wash');
  assert.deepEqual(row.result.legs, []);
  assert.equal(row.result.resolutionSha256, EMPTY_LEGS_SHA256);
  assert.notEqual(row.result.status, 'scored'); // toRow keeps money only for 'scored': all money null
});

test('F1: a non-excluded anchor row does not mark the qualified candidate', () => {
  const live = new Map([['edge|a|anchor', { id: 4, status: 'scored', pnl: 0.5, reason: null, legCount: 2 }]]);
  const logs = [log('a', [ev(3, edgePayload({ tradable: false })), ev(6, edgePayload(), 'resized')], 3)];
  const { candidates } = selectCandidates(logs, live);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].inherited, null);
});

test('M1 (D20): events but no anchor row and no qualifying event -> error, not a silent skip', () => {
  const sel = selectCandidates([log('a', [ev(3, edgePayload({ tradable: false }))], null)], new Map());
  assert.equal(sel.candidates.length, 0);
  assert.equal(sel.errors, 1);
  assert.match(sel.bad[0], /edge\|a: .*no anchor/);
});

test('F5: isDue — calibration endDate, edge computedAt + daysToResolution, unknown => due', () => {
  const now = NOW;
  assert.equal(isDue('calibration', { endDate: new Date(now - DAY).toISOString() }, now), true);
  assert.equal(isDue('calibration', { endDate: new Date(now + DAY).toISOString() }, now), false);
  assert.equal(isDue('calibration', {}, now), true);
  assert.equal(isDue('edge', { computedAt: new Date(now - 3 * DAY).toISOString(), daysToResolution: 2 }, now), true);
  assert.equal(isDue('edge', { computedAt: new Date(now - 1 * DAY).toISOString(), daysToResolution: 2 }, now), false);
  assert.equal(isDue('edge', { computedAt: new Date(now).toISOString(), daysToResolution: null }, now), true);
  assert.equal(isDue('edge', { daysToResolution: 5 }, now), true);
});

test('F5: due candidates are processed before not-due ones (3 not-due + 1 due, maxSignals 1)', async () => {
  const future = { computedAt: new Date(NOW).toISOString(), daysToResolution: 30 };
  const past = { computedAt: new Date(NOW - 10 * DAY).toISOString(), daysToResolution: 1 };
  const logs = [log('n1', [ev(1, edgePayload(future))], 1), log('n2', [ev(2, edgePayload(future))], 2),
    log('due', [ev(3, edgePayload(past))], 3), log('n3', [ev(4, edgePayload(future))], 4)];
  for (let h = 0; h < 4; h++) { // whatever the rotation offset, the due one goes first
    const { deps, calls, opts } = mk({ logs });
    const r = await runScore(deps, opts({ maxSignals: 1, now: NOW + h * 3_600_000 }));
    assert.equal(r.remaining, 3);
    assert.equal(calls.insert[0][0].signalId, 'due', `hour ${h}`);
  }
});

// ---- dev schema-probe fixture (owner ruling R14) ----
import { SCHEMA_PROBE_EDGE_ID } from '../lib/probe-fixtures.mjs';

const fixtureLog = () => log(SCHEMA_PROBE_EDGE_ID, [ev(2709, { id: 'verify-1', shares: 1, netPerShare: 0.01 })], 2709);

test('R14: the schema-probe fixture edge is skipped by exact id and reported, not an error', () => {
  const sel = selectCandidates([fixtureLog(), log('a', [ev(3, edgePayload())], 3)], new Map());
  assert.equal(sel.errors, 0);
  assert.deepEqual(sel.candidates.map((c) => c.signalId), ['a']);
  assert.deepEqual(sel.fixtures, [`edge|${SCHEMA_PROBE_EDGE_ID}`]);
});

test('R14: only kind edge with that exact id is skipped', () => {
  const sel = selectCandidates([
    log(SCHEMA_PROBE_EDGE_ID, [ev(3, edgePayload())], 3, 'calibration'),
    log(`${SCHEMA_PROBE_EDGE_ID}-2`, [ev(4, edgePayload())], 4),
  ], new Map());
  assert.equal(sel.candidates.length, 2);
  assert.deepEqual(sel.fixtures, []);
});

test('R14: runScore with the fixture present answers no errors and logs the skip', async () => {
  const { deps, calls, opts } = mk({ logs: [fixtureLog(), log('a', [ev(3, edgePayload())], 3)] });
  const r = await runScore(deps, opts());
  assert.equal(r.errors, 0);
  assert.equal(r.scored, 1);
  assert.ok(calls.logs.some((l) => l.join(' ').includes(`test fixture skipped edge|${SCHEMA_PROBE_EDGE_ID}`)));
});

test('the run reads live scores first and hands them to the unscored-only log read', async () => {
  const live = new Map([['edge|z|qualified', { id: 9, status: 'scored', pnl: 1, reason: null, legCount: 2 }]]);
  const order = [];
  const { deps, opts } = mk({ logs: [log('a', [ev(3, edgePayload())], 3)], live });
  deps.store.readLiveScores = async () => { order.push('live'); return live; };
  deps.store.readUnscoredSignalLogs = async (l) => { order.push('logs'); assert.equal(l, live); return [log('a', [ev(3, edgePayload())], 3)]; };
  const r = await runScore(deps, opts());
  assert.deepEqual(order, ['live', 'logs']);
  assert.equal(r.scored, 1);
});

test('a failed unscored-log read aborts the run', async () => {
  const { deps, opts } = mk();
  deps.store.readUnscoredSignalLogs = async () => { throw new Error('boom'); };
  const r = await runScore(deps, opts());
  assert.equal(r.status, 'aborted');
  assert.match(r.reason, /store read failed: boom/);
});
