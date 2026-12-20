// test/record-display-store.test.js — signal_score_display writes (lib/record-display-store.mjs) and the /api/score
// display step (lib/score-run.mjs): inline rows for this run's inserts, the 300-row back-fill, budget and degrade rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb, pathKeys, wholeColumns } from './helpers/fake-postgrest.mjs';
import { recordWorld, displayRowsOf } from './helpers/record-fixture.mjs';
import { insertDisplays, planDisplayBackfill, backfillDisplays, BACKFILL_LIMIT, readDisplays } from '../lib/record-display-store.mjs';
import { insertScores, INSERTED_COLS } from '../lib/record-store.mjs';
import { buildDisplay } from '../lib/record-display.mjs';
import { runScore, DISPLAY_RESERVE_MS } from '../lib/score-run.mjs';

const byId = (rows) => new Map(rows.map((r) => [r.score_id, r.display]));

test('back-fill: at most BACKFILL_LIMIT (300) per run, oldest scores first, rows equal buildDisplay of the full payload', async () => {
  assert.equal(BACKFILL_LIMIT, 300);
  const { T } = recordWorld(40, { nEdges: 700, nCal: 500 });
  const n = T.signal_scores.length;
  assert.ok(n > 400, `fixture: ${n}`);
  const want = byId(displayRowsOf(T));
  const db = fakeDb({ ...T, signal_score_display: [] });
  const r1 = await backfillDisplays({}, db);
  assert.deepEqual(r1, { missing: n, filled: 300 });
  const ids1 = db.T.signal_score_display.map((d) => d.score_id);
  assert.deepEqual(
    ids1,
    T.signal_scores
      .map((s) => s.id)
      .sort((a, b) => a - b)
      .slice(0, 300),
  );
  for (const d of db.T.signal_score_display) assert.deepEqual(d.display, want.get(d.score_id), `#${d.score_id}`);
  const r2 = await backfillDisplays({}, db);
  assert.deepEqual(r2, { missing: n - 300, filled: Math.min(300, n - 300) });
  let runs = 2;
  for (; ; runs++) {
    const r = await backfillDisplays({}, db);
    if (!r.filled) {
      assert.equal(r.missing, 0);
      break;
    }
  }
  assert.equal(db.T.signal_score_display.length, n);
  assert.equal(runs, Math.ceil(n / 300));
  assert.deepEqual(byId(db.T.signal_score_display), want);
});

test('back-fill reads only display fields by JSON path (edges: the first leg question, never legs or the payload)', async () => {
  const { T } = recordWorld(41);
  const db = fakeDb({ ...T, signal_score_display: [] });
  await planDisplayBackfill({}, db);
  const ev = db.log.filter((l) => l.t === 'edge_events' || l.t === 'calibration_events');
  assert.ok(ev.length >= 2);
  for (const l of ev) {
    assert.deepEqual(wholeColumns(l.cols), ['seq'], l.cols);
    assert.doesNotMatch(l.cols, /booksUsed/);
    assert.ok(l.desc.some((d) => d[0] === 'in' && d[1] === 'seq' && d[2].length <= 200));
  }
  const edgeCols = ev.find((l) => l.t === 'edge_events').cols;
  assert.match(edgeCols, /p_legq:edge->legs->0->question/);
  assert.deepEqual(pathKeys(edgeCols, 'edge').sort(), ['booksSha256', 'eventTitle', 'family', 'legs', 'resolution']); // resolution: display v2 (PR 6.4)
  const scoreReads = db.log.filter((l) => l.t === 'signal_scores');
  assert.ok(scoreReads.every((l) => l.cols === 'id' || l.cols === 'id, kind, event_seq, legs'));
  assert.ok(scoreReads.filter((l) => l.cols.includes('legs')).every((l) => l.desc.some((d) => d[0] === 'in' && d[1] === 'id' && d[2].length <= 200)));
});

test('planDisplayBackfill writes nothing', async () => {
  const { T } = recordWorld(42);
  const db = fakeDb({ ...T, signal_score_display: [] });
  const plan = await planDisplayBackfill({}, db);
  assert.ok(plan.rows.length > 0);
  assert.ok(db.log.every((l) => l.op === 'select'));
  assert.equal(db.T.signal_score_display.length, 0);
});

test('back-fill throws (fail loud) when a scored event is gone', async () => {
  const { T } = recordWorld(43);
  const db = fakeDb({ ...T, edge_events: [], signal_score_display: [] });
  await assert.rejects(backfillDisplays({}, db), /edge_events seq\(s\) not found/);
});

test('insertDisplays: chunks of 200, confirmed by re-read; a duplicate (another run) is skipped; a silent no-op throws', async () => {
  const rows = Array.from({ length: 450 }, (_, i) => ({ score_id: i + 1, display: { v: 1 } }));
  const db = fakeDb({ signal_score_display: [] });
  assert.equal(await insertDisplays(rows, db), 450);
  assert.deepEqual(db.log.filter((l) => l.op === 'insert').length, 3);
  const dup = fakeDb(
    { signal_score_display: [{ score_id: 2, display: { v: 1 } }] },
    {
      hooks: {
        'signal_score_display:insert': (T, q) =>
          q.rows.some((r) => T.signal_score_display.some((x) => x.score_id === r.score_id))
            ? { code: '23505', message: 'duplicate key value violates unique constraint "signal_score_display_pkey"' }
            : null,
      },
    },
  );
  assert.equal(
    await insertDisplays(
      [
        { score_id: 1, display: {} },
        { score_id: 2, display: {} },
        { score_id: 3, display: {} },
      ],
      dup,
    ),
    3,
  );
  assert.deepEqual(dup.T.signal_score_display.map((d) => d.score_id).sort(), [1, 2, 3]);
  const noop = fakeDb(
    { signal_score_display: [] },
    {
      hooks: {
        'signal_score_display:insert': (T, q) => {
          q.rows = [];
          return null;
        },
      },
    },
  );
  await assert.rejects(insertDisplays([{ score_id: 9, display: {} }], noop), /not present after insert: 9/);
  const missing = fakeDb({}, { missing: ['signal_score_display'] });
  await assert.rejects(insertDisplays([{ score_id: 9, display: {} }], missing), (e) => e.displayMissing === true);
  await assert.rejects(readDisplays(missing), (e) => e.displayMissing === true);
});

test('insertScores returns exactly the rows this call inserted (id + key + event_seq)', async () => {
  const db = fakeDb({ signal_scores: [] });
  const res = {
    status: 'scored',
    legs: [{ marketId: '1' }],
    resolutionSha256: 'h',
    shares: 1,
    cost: 1,
    fees: 0,
    paid: 1,
    pnl: 0,
    ret: 0,
    promisedMet: true,
    won: null,
  };
  const got = await insertScores(
    [
      { kind: 'edge', signalId: 'a', basis: 'qualified', eventSeq: 5, result: res },
      { kind: 'calibration', signalId: 'b', basis: 'anchor', eventSeq: 7, result: res },
    ],
    db,
  );
  assert.deepEqual(got, [
    { id: 1, kind: 'edge', signal_id: 'a', basis: 'qualified', event_seq: 5, supersedes: null },
    { id: 2, kind: 'calibration', signal_id: 'b', basis: 'anchor', event_seq: 7, supersedes: null },
  ]);
  assert.ok(db.log.filter((l) => l.op === 'insert').length === 1);
  assert.equal(INSERTED_COLS, 'id, kind, signal_id, basis, event_seq, supersedes');
});

// ---------------------------------------------------------------- runScore display step

const edgePayload = (id) => ({
  id,
  family: 'partition',
  eventTitle: `E ${id}`,
  legs: [{ marketId: `m${id}`, token: 't', side: 'YES', question: `Q ${id}?` }],
  shares: 10,
  perShareCost: 0.9,
  gross: 2.1,
  net: 2,
  payout: 1,
  tradable: true,
  booksSha256: `b${id}`,
  computedAt: '2026-12-01T00:00:00Z',
  daysToResolution: 1,
});
const settled = (id) => ({
  id,
  closed: true,
  umaResolutionStatus: 'resolved',
  outcomes: '["Yes","No"]',
  outcomePrices: '["1","0"]',
  closedTime: '2026-12-03 10:00:00+00',
});

function deps({ n = 3, insertDisplays: ins, backfill, clock } = {}) {
  const logs = Array.from({ length: n }, (_, i) => ({
    kind: 'edge',
    signalId: `s${i}`,
    events: [{ seq: 10 + i, kind: 'opened', payload: edgePayload(`s${i}`) }],
    anchorSeq: 10 + i,
  }));
  const calls = { displays: [], backfill: 0, log: [] };
  let nextId = 100;
  const d = {
    store: {
      readLiveScores: async () => new Map(),
      readUnscoredSignalLogs: async () => logs,
      insertScores: async (items) =>
        items.map((it) => ({
          id: ++nextId,
          kind: it.kind,
          signal_id: it.signalId,
          basis: it.basis,
          event_seq: it.eventSeq,
          supersedes: it.supersedes ?? null,
        })),
      insertDisplays:
        ins ??
        (async (rows) => {
          calls.displays.push(...rows);
          return rows.length;
        }),
      backfillDisplays:
        backfill ??
        (async () => {
          calls.backfill++;
          return { missing: 5, filled: 5 };
        }),
    },
    ingest: { getClosedMarkets: async (ids) => new Map(ids.map((id) => [id, settled(id)])) },
    log: (...a) => calls.log.push(a.join(' ')),
  };
  return { d, calls, logs, clock };
}

test('runScore: one display row per inserted score, built from the scored payload + the row legs; then the back-fill', async () => {
  const { d, calls, logs } = deps();
  const s = await runScore(d, { now: Date.parse('2026-12-18T00:00:00Z'), budgetMs: 50_000, clock: () => 0 });
  assert.equal(s.status, 'complete');
  assert.equal(s.errors, 0);
  assert.deepEqual(s.displays, { status: 'ok', written: 3, backfilled: 5, missingBefore: 5 });
  assert.equal(calls.backfill, 1);
  assert.deepEqual(
    calls.displays.map((r) => r.score_id),
    [101, 102, 103],
  );
  for (const [i, r] of calls.displays.entries()) {
    const p = logs.find((l) => l.signalId === `s${i}`).events[0].payload;
    const legs = [
      {
        marketId: `ms${i}`,
        closed: true,
        umaResolutionStatus: 'resolved',
        resolutionStatus: null,
        outcomes: '["Yes","No"]',
        outcomePrices: '["1","0"]',
        closedTime: '2026-12-03 10:00:00+00',
        token: 't',
        side: 'YES',
        won: true,
      },
    ];
    assert.deepEqual(r.display, buildDisplay({ kind: 'edge', legs }, p));
    assert.equal(r.display.eventTitle, `E s${i}`);
    assert.equal(r.display.resolvedAt, '2026-12-03T10:00:00.000Z');
  }
});

test('runScore: the back-fill is skipped when less than DISPLAY_RESERVE_MS of budget is left', async () => {
  let t = 0;
  const { d, calls } = deps({
    insertDisplays: async (rows) => {
      t = 45_000;
      return rows.length;
    },
  });
  const s = await runScore(d, { now: Date.parse('2026-12-18T00:00:00Z'), budgetMs: 50_000, clock: () => t });
  assert.equal(DISPLAY_RESERVE_MS, 10_000);
  assert.equal(calls.backfill, 0);
  assert.equal(s.displays.status, 'backfill_skipped_budget');
  assert.equal(s.errors, 0);
});

test('runScore: display table missing -> logged loudly, status table_missing, scoring unaffected (no 503)', async () => {
  const missing = Object.assign(new Error('record-display-store insert: Could not find the table'), { displayMissing: true });
  const { d, calls } = deps({
    insertDisplays: async () => {
      throw missing;
    },
    backfill: async () => {
      throw missing;
    },
  });
  const s = await runScore(d, { now: Date.parse('2026-12-18T00:00:00Z'), budgetMs: 50_000, clock: () => 0 });
  assert.equal(s.status, 'complete');
  assert.equal(s.scored, 3);
  assert.equal(s.errors, 0);
  assert.equal(s.displays.status, 'table_missing');
  assert.equal(calls.backfill, 0); // not attempted once the table is known missing
  assert.equal(calls.log.filter((l) => /DISPLAY TABLE MISSING \(apply migration 0024\)/.test(l)).length, 1);
});

test('runScore: any other display error counts in errors (route 503) but scores stay written', async () => {
  const { d, calls } = deps({
    backfill: async () => {
      throw new Error('permission denied for table signal_score_display');
    },
  });
  const s = await runScore(d, { now: Date.parse('2026-12-18T00:00:00Z'), budgetMs: 50_000, clock: () => 0 });
  assert.equal(s.status, 'complete');
  assert.equal(s.scored, 3);
  assert.equal(s.errors, 1);
  assert.equal(s.displays.status, 'error');
  assert.equal(calls.displays.length, 3);
  assert.ok(calls.log.some((l) => /DISPLAY BACKFILL FAILED/.test(l)));
});

test('runScore: with no candidates the back-fill still runs (self-healing on quiet hours)', async () => {
  const { d, calls } = deps({ n: 0 });
  const s = await runScore(d, { now: Date.parse('2026-12-18T00:00:00Z'), budgetMs: 50_000, clock: () => 0 });
  assert.equal(calls.backfill, 1);
  assert.equal(s.displays.backfilled, 5);
});

test('runScore: a store without display functions behaves exactly as before (no displays key)', async () => {
  const { d } = deps();
  delete d.store.insertDisplays;
  delete d.store.backfillDisplays;
  const s = await runScore(d, { now: Date.parse('2026-12-18T00:00:00Z'), budgetMs: 50_000, clock: () => 0 });
  assert.equal('displays' in s, false);
  assert.equal(s.scored, 3);
});

test('the /api/score route wires the settled-first reads + insertDisplays + backfillDisplays into runScore', () => {
  const { readFileSync } = require_('node:fs');
  const src = readFileSync(new URL('../app/api/score/route.ts', import.meta.url), 'utf8');
  assert.match(src, /import \{ insertDisplays, backfillDisplays \} from '@\/lib\/record-display-store\.mjs';/);
  assert.match(src, /store: \{ readUnscoredLegs, readSignalLogsFor, readLiveScores, insertScores, insertDisplays, backfillDisplays \}/);
});
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);
