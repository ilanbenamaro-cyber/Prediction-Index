// test/record-display.test.js — the /track-record display read (ruling R10, migration 0024): the display builder holds
// exactly what the page needs (the page model from display rows + record_counts() equals the old full read's model),
// the page read never touches the event logs, and it degrades loudly to the old read when 0024 is absent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb, wholeColumns } from './helpers/fake-postgrest.mjs';
import { recordWorld, logsOf, displayRowsOf, recordRpcs } from './helpers/record-fixture.mjs';
import { buildDisplay, viewFromDisplay, recordCounts, countsFromRpc, DISPLAY_VERSION, legsResolvedAt } from '../lib/record-display.mjs';
import { readTrackRecordData, readTrackRecordEvents, SCORE_LIGHT_COLS } from '../lib/record-page-read.mjs';
import { buildTrackRecord, trackRecordPage, pageParam, asOfUtc } from '../lib/record-format.mjs';
import { readSignalLogs } from '../lib/record-store.mjs';

const EVENT_TABLES = new Set(['edge_events', 'calibration_events', 'edge_anchors', 'calibration_anchors']);
/** A client that THROWS on any event-log table access (from() or a hook), so a passing read never touched them. */
function noEventsClient(db) {
  return {
    from(t) {
      if (EVENT_TABLES.has(t)) throw new Error(`event log touched: ${t}`);
      return db.from(t);
    },
    rpc: (...a) => db.rpc(...a),
  };
}
const withDisplays = (T) => ({ ...T, signal_score_display: displayRowsOf(T) });
const strip = ({ missingDisplay, ...rest }) => rest;
const modelOf = (d) => buildTrackRecord({ scores: d.scores, logs: d.logs ?? [], displays: d.displays, counts: d.counts, tableMissing: d.scoresTableMissing });

for (const seed of [1, 2, 3, 4, 5]) {
  test(`seed ${seed}: the page model from display rows + record_counts() equals the old full read's model`, async () => {
    const { T } = recordWorld(seed);
    const oldD = await readTrackRecordEvents(fakeDb(T));
    const oldModel = modelOf(oldD);
    assert.ok(oldModel.scored.length > 10 && oldModel.notCounted.length > 3 && oldModel.binsHeld.length > 0, 'fixture too thin');
    assert.ok(oldModel.guaranteed.open + oldModel.statistical.open > 0 && oldModel.notCountedLogged > 0, 'fixture has no open / not-counted');
    const db = fakeDb(withDisplays(T), { rpcs: recordRpcs });
    const newD = await readTrackRecordData(noEventsClient(db), { log: () => assert.fail('no fallback expected') });
    assert.equal(newD.source, 'display');
    const newModel = modelOf(newD);
    assert.deepEqual(strip(newModel), strip(oldModel));
    assert.equal(newModel.missingDisplay, 0);
    // and it reads a fraction of the old bytes
    const oldDb = fakeDb(T);
    await readTrackRecordEvents(oldDb);
    const bytes = (c) => c.log.reduce((n, l) => n + l.bytes, 0);
    assert.ok(bytes(db) < bytes(oldDb) / 2, `new ${bytes(db)} B vs old ${bytes(oldDb)} B`);
  });
}

test('the page read NEVER touches *_events / *_anchors (fake throws on them) and selects no legs or payload column', async () => {
  const { T } = recordWorld(7);
  const db = fakeDb(withDisplays(T), { rpcs: recordRpcs });
  const d = await readTrackRecordData(noEventsClient(db));
  assert.equal(d.source, 'display');
  assert.ok(db.log.length > 0);
  for (const l of db.log) {
    assert.ok(!EVENT_TABLES.has(l.t), l.t);
    if (l.op !== 'select') continue;
    assert.ok(!wholeColumns(l.cols).includes('legs') && !wholeColumns(l.cols).includes('*'), `${l.t}: ${l.cols}`);
    assert.ok(l.rng === null && l.lim === 1000, `${l.t}: keyset page, not offset`);
  }
  assert.ok(db.log.some((l) => l.t === 'rpc:record_counts'));
  assert.doesNotMatch(SCORE_LIGHT_COLS, /legs/);
});

test('keyset paging: > 1,000 score and display rows are all read', async () => {
  const { T } = recordWorld(8, { nEdges: 1500, nCal: 900 });
  assert.ok(T.signal_scores.length > 1000);
  const db = fakeDb(withDisplays(T), { rpcs: recordRpcs });
  const d = await readTrackRecordData(noEventsClient(db));
  assert.equal(d.scores.length, T.signal_scores.length);
  assert.equal(d.displays.size, T.signal_scores.length);
  assert.deepEqual(strip(modelOf(d)), strip(modelOf(await readTrackRecordEvents(fakeDb(T)))));
});

test('0024 absent (no display table): falls back to the old read, LOUDLY', async () => {
  const { T } = recordWorld(9);
  const logs = [];
  const d = await readTrackRecordData(fakeDb(T, { missing: ['signal_score_display'], rpcs: recordRpcs }), { log: (...a) => logs.push(a.join(' ')) });
  assert.equal(d.source, 'events');
  assert.ok(Array.isArray(d.logs) && d.logs.length > 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /TRACK RECORD FALLBACK.*0024/);
  assert.deepEqual(modelOf(d), modelOf(await readTrackRecordEvents(fakeDb(T))));
});

test('0024 half-applied (table but no record_counts RPC): falls back loudly', async () => {
  const { T } = recordWorld(10);
  const logs = [];
  const d = await readTrackRecordData(fakeDb(withDisplays(T)), { log: (...a) => logs.push(a.join(' ')) });
  assert.equal(d.source, 'events');
  assert.match(logs[0], /TRACK RECORD FALLBACK/);
});

test('signal_scores missing (0021 not applied) -> scoresTableMissing, no throw', async () => {
  const d = await readTrackRecordData(fakeDb({}, { missing: ['signal_scores', 'signal_score_display'] }), { log: () => {} });
  assert.equal(d.scoresTableMissing, true);
  assert.equal(modelOf(d).tableMissing, true);
});

test('any other error throws (the page shows ErrorState), never a silent fallback', async () => {
  const { T } = recordWorld(11);
  const db = fakeDb(withDisplays(T), {
    rpcs: recordRpcs,
    hooks: { 'rpc:record_counts': () => ({ code: '57014', message: 'canceling statement due to statement timeout' }) },
  });
  await assert.rejects(readTrackRecordData(db, { log: () => assert.fail('must not fall back') }), /statement timeout/);
  const db2 = fakeDb(withDisplays(T), { rpcs: recordRpcs, hooks: { 'signal_score_display:select': () => ({ code: '42501', message: 'permission denied' }) } });
  await assert.rejects(readTrackRecordData(db2, { log: () => assert.fail('must not fall back') }), /permission denied/);
});

test('a score row without its display row yet renders by id and is counted in missingDisplay', async () => {
  const { T } = recordWorld(12);
  const rows = displayRowsOf(T);
  const dropped = rows.pop(); // the newest score's display is not written yet
  const db = fakeDb({ ...T, signal_score_display: rows }, { rpcs: recordRpcs });
  const v = modelOf(await readTrackRecordData(db));
  const row = [...v.scored, ...v.notCounted].find(
    (r) =>
      r.key.startsWith(`${T.signal_scores.find((s) => s.id === dropped.score_id).kind}|`) &&
      r.signalId === T.signal_scores.find((s) => s.id === dropped.score_id).signal_id,
  );
  if (row) {
    // the dropped row may be superseded history (not listed)
    assert.equal(v.missingDisplay, 1);
    assert.match(row.label, /^(edge|calibration) [0-9a-f]{8}$/);
  }
  const counts = countsFromRpc(recordRpcs.record_counts({ ...T, signal_score_display: rows })[0]);
  assert.equal(counts.missingDisplay, 1);
});

test('buildDisplay: the payload subset + the score-derived fields, nulls omitted, JSON round trip unchanged', () => {
  const edge = buildDisplay(
    { kind: 'edge', legs: [{ closedTime: '2026-12-05 10:00:00+00' }, { closedTime: '2026-12-06 09:00:00+00' }] },
    {
      eventTitle: 'Who wins?',
      family: 'partition',
      booksSha256: 'bb',
      legs: [{ question: 'A?', marketId: 'm1' }, { question: 'B?' }],
      net: 5,
      booksUsed: [[1]],
    },
  );
  assert.deepEqual(edge, {
    v: DISPLAY_VERSION,
    eventTitle: 'Who wins?',
    family: 'partition',
    booksSha256: 'bb',
    legQuestion: 'A?',
    resolvedAt: '2026-12-06T09:00:00.000Z',
  });
  const cal = buildDisplay(
    { kind: 'calibration', legs: [{ side: 'NO', won: false, closedTime: null }] },
    {
      question: 'Q?',
      marketId: 'mc',
      booksSha256: null,
      side: 'NO',
      binKey: 'k',
      binsVersion: 'v',
      bin: { n: 3, rate: 0.2, lo: null, hi: 0.4 },
      evPerShare: 1,
    },
  );
  assert.deepEqual(cal, {
    v: DISPLAY_VERSION,
    question: 'Q?',
    marketId: 'mc',
    side: 'NO',
    binKey: 'k',
    binsVersion: 'v',
    bin: { rate: 0.2, hi: 0.4 },
    legSide: 'NO',
    legWon: false,
  });
  for (const d of [edge, cal]) assert.deepEqual(JSON.parse(JSON.stringify(d)), d);
  assert.deepEqual(buildDisplay({ kind: 'edge', legs: [] }, null), { v: DISPLAY_VERSION });
  assert.equal(legsResolvedAt([{ closedTime: 'nope' }]), null);
});

test('viewFromDisplay returns the payload-shaped fields the page reads', () => {
  const v = viewFromDisplay('edge', { v: 1, eventTitle: 'E', legQuestion: 'A?', family: 'f', booksSha256: 'b', resolvedAt: '2026-12-06T09:00:00.000Z' });
  assert.deepEqual(v, {
    payload: { eventTitle: 'E', family: 'f', booksSha256: 'b', legs: [{ question: 'A?' }] },
    resolvedAt: '2026-12-06T09:00:00.000Z',
    leg0: null,
  });
  const c = viewFromDisplay('calibration', { v: 1, marketId: 'm', bin: { rate: 0.1 }, legSide: 'YES' });
  assert.deepEqual(c, { payload: { marketId: 'm', bin: { rate: 0.1 } }, resolvedAt: null, leg0: { side: 'YES', won: undefined } });
});

test('recordCounts (the RPC twin) agrees with the old model on open / not counted / anchors', async () => {
  for (const seed of [21, 22, 23]) {
    const { T } = recordWorld(seed);
    const logs = await readSignalLogs(fakeDb(T));
    const c = recordCounts(logs, T.signal_scores, new Set());
    const v = buildTrackRecord({ scores: T.signal_scores, logs });
    assert.equal(c.edgeOpen, v.guaranteed.open);
    assert.equal(c.calibrationOpen, v.statistical.open);
    assert.equal(c.notCountedLogged, v.notCountedLogged);
    assert.equal(c.missingDisplay, T.signal_scores.length);
    assert.deepEqual(recordCounts(logsOf(T), T.signal_scores, null).countedAnchorKeys, c.countedAnchorKeys);
  }
});

test('countsFromRpc: bigint strings accepted; malformed rows throw', () => {
  assert.deepEqual(
    countsFromRpc({ edge_open: '3', calibration_open: 0, not_counted_logged: '12', missing_display: '0', counted_anchor_keys: ['edge|b', 'edge|a'] }),
    { edgeOpen: 3, calibrationOpen: 0, notCountedLogged: 12, missingDisplay: 0, countedAnchorKeys: ['edge|a', 'edge|b'] },
  );
  assert.throws(() => countsFromRpc({ edge_open: null }), /bad edge_open/);
  assert.throws(() => countsFromRpc({ edge_open: 1, calibration_open: 1, not_counted_logged: 1, missing_display: -1 }), /bad missing_display/);
});

test('the cached page entry holds ONE page of rows: stays far below the 2 MB data-cache limit at 20k rows', () => {
  const { T } = recordWorld(30);
  const base = T.signal_scores;
  const scores = [];
  for (let i = 0; i < 20_000; i++) scores.push({ ...base[i % base.length], id: i + 1, signal_id: `s${i}`, supersedes: null });
  const disp = new Map(
    scores.map((r) => [
      r.id,
      {
        v: 1,
        eventTitle: `A fairly long event title number ${r.id} for size`,
        legQuestion: 'Q?',
        booksSha256: 'f'.repeat(64),
        resolvedAt: '2026-12-06T09:00:00.000Z',
      },
    ]),
  );
  const v = buildTrackRecord({
    scores,
    displays: disp,
    counts: { edgeOpen: 1, calibrationOpen: 2, notCountedLogged: 3, missingDisplay: 0, countedAnchorKeys: [] },
  });
  const entry = JSON.stringify(trackRecordPage(v, 1, 1, { asOf: '2026-12-18T12:00:00.000Z', source: 'display' }));
  assert.ok(entry.length < 200 * 1024, `${entry.length} B`);
  const p = trackRecordPage(v, 9999, 'x', { asOf: 'x', source: 'display' });
  assert.equal(p.table.page, p.table.pages);
  assert.equal(p.table.status, 'counted');
  assert.equal(p.table.kind, 'all');
});

test('pageParam / asOfUtc', () => {
  assert.equal(pageParam(undefined), 1);
  assert.equal(pageParam('3'), 3);
  assert.equal(pageParam('-2'), 1);
  assert.equal(pageParam('2.9'), 2);
  assert.equal(pageParam('1e12'), 100_000);
  assert.equal(asOfUtc('2026-12-18T09:05:59.000Z'), '09:05 UTC');
  assert.equal(asOfUtc(null), null);
});
