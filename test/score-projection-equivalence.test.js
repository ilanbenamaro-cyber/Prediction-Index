// test/score-projection-equivalence.test.js — the hourly score run's two-phase read (audit BE P0-2) and the
// `l0:legs->0` live read choose the SAME events and write the SAME rows as the old full read. Old = verbatim origin/main
// record-store (test/fixtures/legacy/record-store.legacy.mjs); new = lib/record-store.mjs; both over the same fake
// PostgREST tables, through the real runScore. Also pins every projection the run reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb, wholeColumns, pathKeys } from './helpers/fake-postgrest.mjs';
import * as legacy from './fixtures/legacy/record-store.legacy.mjs';
import {
  readUnscoredSignalLogs,
  readLiveScores,
  EDGE_LIGHT_FIELDS,
  CAL_LIGHT_FIELDS,
  EDGE_PAYLOAD_FIELDS,
  CAL_PAYLOAD_FIELDS,
  LIVE_SCORES_SELECT,
  liveSummary,
} from '../lib/record-store.mjs';
import { runScore, selectCandidates, isDue } from '../lib/score-run.mjs';
import { readLatestBinsHead, readLatestBins, BINS_HEAD_COLS } from '../lib/calibration-store.mjs';

import { NOW, fixture } from './helpers/score-fixture.mjs';

async function scoreWith(store, client, markets, now = NOW) {
  const inserted = [];
  const logs = [];
  const deps = {
    store: {
      readLiveScores: () => store.readLiveScores(client),
      readUnscoredSignalLogs: (live) => store.readUnscoredSignalLogs(live, client),
      insertScores: async (rows) => {
        inserted.push(...rows);
      },
    },
    ingest: { getClosedMarkets: async (ids) => new Map(ids.filter((id) => markets.has(id)).map((id) => [id, markets.get(id)])) },
    log: (...a) => logs.push(a.join(' ')),
  };
  const summary = await runScore(deps, { now, budgetMs: 50_000, clock: () => 0, maxSignals: 2000 });
  delete summary.ms;
  return { summary, inserted, logs };
}

for (const seed of [1, 2, 3, 4]) {
  test(`seed ${seed}: two-phase read picks the same events, runScore writes byte-identical rows`, async () => {
    const { T, markets } = fixture(seed);
    const A = fakeDb(T),
      B = fakeDb(T);
    const liveOld = await legacy.readLiveScores(A);
    const liveNew = await readLiveScores(B);
    // legCount is 0/1 now; the old count only ever mattered as 0 vs > 0
    assert.deepEqual(
      [...liveNew],
      [...liveOld].map(([k, v]) => [k, { ...v, legCount: v.legCount > 0 ? 1 : 0 }]),
    );
    const selOld = selectCandidates(await legacy.readUnscoredSignalLogs(liveOld, A), liveOld);
    const selNew = selectCandidates(await readUnscoredSignalLogs(liveNew, B), liveNew);
    assert.ok(selOld.candidates.length > 20, `fixture too thin: ${selOld.candidates.length}`);
    assert.deepEqual(selNew, selOld); // same events, same FULL payloads, same errors / bad / fixtures
    for (const now of [NOW, NOW + 30 * 86_400_000]) {
      assert.deepEqual(
        selNew.candidates.map((c) => isDue(c.kind, c.payload, now)),
        selOld.candidates.map((c) => isDue(c.kind, c.payload, now)),
      );
    }
    const oldRun = await scoreWith(legacy, fakeDb(T), markets);
    const newRun = await scoreWith({ readLiveScores, readUnscoredSignalLogs }, fakeDb(T), markets);
    assert.ok(oldRun.inserted.length > 5, `fixture scores too little: ${oldRun.inserted.length}`);
    assert.equal(JSON.stringify(newRun.inserted), JSON.stringify(oldRun.inserted));
    assert.deepEqual(newRun.summary, oldRun.summary);
    assert.deepEqual(newRun.logs, oldRun.logs);
    // and it reads less (tiny fixture legs; the real ratio is measured on prod)
    const bytes = (c) => c.log.reduce((n, l) => n + l.bytes, 0);
    assert.ok(bytes(B) < bytes(A), `old ${bytes(A)} B, new ${bytes(B)} B`);
  });
}

test('projection pin: the score run never selects a whole payload column or legs', async () => {
  const { T, markets } = fixture(9);
  const c = fakeDb(T);
  await scoreWith({ readLiveScores, readUnscoredSignalLogs }, c, markets);
  const FORBIDDEN = ['edge', 'signal', 'logged_edge', 'logged_signal', 'legs', 'books', 'payload', 'bins', '*'];
  const reads = c.log.filter((l) => l.op === 'select');
  assert.ok(reads.length > 4);
  for (const l of reads) {
    for (const col of wholeColumns(l.cols)) assert.ok(!FORBIDDEN.includes(col), `${l.t}: ${l.cols}`);
    assert.doesNotMatch(l.cols, /booksUsed/);
  }
  const ev = (t) => reads.filter((l) => l.t === t);
  for (const [t, col, light, full] of [
    ['edge_events', 'edge', EDGE_LIGHT_FIELDS, EDGE_PAYLOAD_FIELDS],
    ['calibration_events', 'signal', CAL_LIGHT_FIELDS, CAL_PAYLOAD_FIELDS],
  ]) {
    const lightReads = ev(t).filter((l) => !l.desc.some((d) => d[0] === 'in' && d[1] === 'seq'));
    const fullReads = ev(t).filter((l) => l.desc.some((d) => d[0] === 'in' && d[1] === 'seq'));
    assert.ok(lightReads.length > 0 && fullReads.length > 0, t);
    for (const l of lightReads) {
      assert.deepEqual(pathKeys(l.cols, col), light, l.cols); // phase 1: light fields only (no legs, no bin, ...)
      assert.ok(l.desc.some((d) => d[0] === 'gt' && d[1] === 'seq') && l.lim === 1000 && l.rng === null, 'keyset page, not offset');
      const ids = l.desc.find((d) => d[0] === 'in' && d[1] !== 'kind')[2];
      assert.ok(ids.length <= 200);
    }
    for (const l of fullReads) {
      assert.deepEqual(pathKeys(l.cols, col), full, l.cols); // phase 3: the full scoring payload, only for chosen seqs
      assert.ok(l.desc.find((d) => d[1] === 'seq')[2].length <= 200);
    }
  }
  assert.ok(!EDGE_LIGHT_FIELDS.includes('legs') && EDGE_LIGHT_FIELDS.every((f) => EDGE_PAYLOAD_FIELDS.includes(f)));
  assert.ok(CAL_LIGHT_FIELDS.every((f) => CAL_PAYLOAD_FIELDS.includes(f)));
  const live = reads.filter((l) => l.t === 'signal_scores');
  assert.ok(live.length > 0 && live.every((l) => l.cols === LIVE_SCORES_SELECT));
  assert.deepEqual(pathKeys(LIVE_SCORES_SELECT, 'legs'), ['0']);
});

test('phase 3 fetches the full payload ONLY for chosen events (one per candidate)', async () => {
  const { T } = fixture(5);
  const c = fakeDb(T);
  const live = await readLiveScores(c);
  const logs = await readUnscoredSignalLogs(live, c);
  const { candidates } = selectCandidates(logs, live);
  const fetched = c.log.filter((l) => l.desc.some((d) => d[0] === 'in' && d[1] === 'seq')).flatMap((l) => l.desc.find((d) => d[1] === 'seq')[2]);
  assert.deepEqual(
    [...fetched].sort((a, b) => a - b),
    candidates.map((x) => x.eventSeq).sort((a, b) => a - b),
  );
  const events = T.edge_events.length + T.calibration_events.length;
  assert.ok(fetched.length < events / 3, `${fetched.length} of ${events}`);
});

test('keyset paging: > 1,000 events for one id are all read, in seq order', async () => {
  const p = { id: 'x', tradable: false, net: 0, shares: 1, perShareCost: 1, legs: [{ marketId: 'm', side: 'YES', token: 't' }], payout: 1, gross: 0 };
  const evs = Array.from({ length: 2345 }, (_, i) => ({ seq: i + 1, edge_id: 'x', kind: i ? 'resized' : 'opened', edge: p }));
  const c = fakeDb({ edge_events: evs, edge_anchors: [{ edge_id: 'x', opened_seq: 1 }], calibration_events: [], calibration_anchors: [], signal_scores: [] });
  const logs = await readUnscoredSignalLogs(new Map(), c);
  assert.equal(logs[0].events.length, 2345);
  assert.deepEqual(
    logs[0].events.map((e) => e.seq),
    evs.map((e) => e.seq),
  );
  assert.deepEqual(logs[0].events[0].payload, Object.fromEntries(EDGE_PAYLOAD_FIELDS.filter((f) => p[f] !== undefined).map((f) => [f, p[f]]))); // the anchor event is chosen: full payload
});

test('a chosen event that vanished between the phases throws (fail loud, nothing scored)', async () => {
  const { T } = fixture(6);
  const c = fakeDb(T, {
    hooks: {
      'edge_events:select': (tables, q) => {
        if (q.desc.some((d) => d[1] === 'seq' && d[0] === 'in')) tables.edge_events = [];
      },
    },
  });
  await assert.rejects(readUnscoredSignalLogs(await readLiveScores(c), c), /seq\(s\) not found/);
});

test('liveSummary: legCount is 0/1 from l0 (light) or legs (full row, verify-scores)', () => {
  const base = { id: 1, status: 'excluded', pnl: null, reason: 'r' };
  assert.equal(liveSummary({ ...base, l0: null }).legCount, 0);
  assert.equal(liveSummary({ ...base, l0: { marketId: 'm' } }).legCount, 1);
  assert.equal(liveSummary({ ...base, legs: [] }).legCount, 0);
  assert.equal(liveSummary({ ...base, legs: [{}, {}] }).legCount, 1);
});

test('readLatestBinsHead selects version + watermark only; readLatestBins names its columns (no *)', async () => {
  const row = {
    version: 'v9',
    built_at: '2026-12-01T00:00:00Z',
    sample_count: 5,
    market_count: 2,
    watermark: '2026-11-30T00:00:00Z',
    config: {},
    bins: [{ key: 'k' }],
  };
  const c = fakeDb({ calibration_bins: [row] });
  assert.deepEqual(await readLatestBinsHead(c), { version: 'v9', watermark: '2026-11-30T00:00:00Z' });
  assert.equal(c.log[0].cols, BINS_HEAD_COLS);
  assert.deepEqual(wholeColumns(c.log[0].cols), ['version', 'watermark']);
  const full = await readLatestBins(c);
  assert.equal(full.version, 'v9');
  assert.ok(full.bins.has('k'));
  assert.ok(!wholeColumns(c.log[1].cols).includes('*'));
  assert.equal(await readLatestBinsHead(fakeDb({ calibration_bins: [] })), null);
});

test('a light page cancelled by a statement timeout (57014) is retried; a persistent timeout throws', async () => {
  const { T } = fixture(8);
  let left = 2;
  const flaky = fakeDb(T, {
    hooks: {
      'edge_events:select': (_t, q) =>
        q.desc.some((d) => d[0] === 'gt') && left-- > 0 ? { code: '57014', message: 'canceling statement due to statement timeout' } : null,
    },
  });
  const live = await readLiveScores(flaky);
  const ok = await readUnscoredSignalLogs(live, flaky);
  assert.deepEqual(selectCandidates(ok, live), selectCandidates(await readUnscoredSignalLogs(live, fakeDb(T)), live));
  const dead = fakeDb(T, {
    hooks: {
      'edge_events:select': (_t, q) => (q.desc.some((d) => d[0] === 'gt') ? { code: '57014', message: 'canceling statement due to statement timeout' } : null),
    },
  });
  await assert.rejects(readUnscoredSignalLogs(live, dead), /statement timeout/);
  // other errors are never retried
  let calls = 0;
  const other = fakeDb(T, {
    hooks: { 'edge_events:select': (_t, q) => (q.desc.some((d) => d[0] === 'gt') ? (calls++, { code: '42703', message: 'column does not exist' }) : null) },
  });
  await assert.rejects(readUnscoredSignalLogs(live, other), /column does not exist/);
  assert.equal(calls, 1);
});
