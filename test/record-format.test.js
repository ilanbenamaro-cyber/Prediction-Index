// test/record-format.test.js — the /track-record view model (spec §6, O1–O8, controller ruling R4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTrackRecord, rowLabel, pageSlice, RECORD_PAGE_SIZE, NOT_COUNTED_NOTE, RECORD_SUB_LEAD, TABLE_MISSING_NOTE, binInterval,
} from '../lib/record-format.mjs';
import * as recordFormat from '../lib/record-format.mjs';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const hex = (c) => c.repeat(16);
const legs2 = [{ marketId: 'm1', token: 't1', side: 'YES', question: 'BTC above $110k on Dec 31?' },
  { marketId: 'm2', token: 't2', side: 'NO', question: 'BTC above $115k on Dec 31?' }];
const edgePayload = (c, o = {}) => ({
  id: hex(c), family: 'threshold', eventTitle: `Event ${c}`, legs: legs2, shares: 100, perShareCost: 0.98,
  gross: 2.2, net: 2, payout: 1, tradable: true, ...o,
});
const calPayload = (c, o = {}) => ({
  kind: 'calibration', id: hex(c), marketId: `mc${c}`, question: `Will ${c} happen?`, side: 'NO', token: 'tc',
  bin: { n: 1840, rate: 0.19, lo: 0.16, hi: 0.22 }, binKey: 'sports|1|H1', binsVersion: 'bv1',
  evPerShare: 0.05, shares: 100, perShareCost: 0.8, perShareFee: 0, tradable: true, ...o,
});
const log = (kind, c, events, anchorSeq = null) => ({ kind, signalId: hex(c), events, anchorSeq });
const ev = (seq, payload, kind = 'opened') => ({ seq, kind, payload });

let nextId = 1;
const row = (kind, c, o = {}) => ({
  id: nextId++, kind, signal_id: hex(c), basis: 'qualified', event_seq: 1, status: 'scored', reason: null,
  legs: [{ marketId: 'm1', side: 'YES', won: true, closedTime: '2026-12-05 10:00:00+00' }],
  resolution_sha256: 'ab'.repeat(32), shares: '100', cost: '98', fees: '0.2', paid: '100', pnl: '1.8',
  ret: '0.018', promised_met: true, won: null, scored_at: '2026-12-06T10:00:00Z', supersedes: null, ...o,
});

function fixture() {
  nextId = 1;
  const logs = [
    log('edge', 'a', [ev(1, edgePayload('a'))]),
    log('edge', 'b', [ev(1, edgePayload('b', { family: 'exclusive' }))]),
    log('edge', 'c', [ev(1, edgePayload('c'))]),
    log('edge', 'd', [ev(1, edgePayload('d'))]),
    log('edge', 'e', [ev(1, edgePayload('e'))]), // counted, no row => open
    log('calibration', 'f', [ev(1, calPayload('f'))]),
    log('edge', 'g', [ev(1, edgePayload('g', { tradable: false }))], 1), // never qualified => not counted
    log('edge', 'h', [ev(1, edgePayload('h', { net: 0.4 }))], 1), // dust, not counted, not scored yet
  ];
  const old = row('edge', 'a', { pnl: '-50', ret: '-0.5' });
  const scores = [
    old,
    row('edge', 'a', { pnl: '1.8', ret: '0.02', supersedes: old.id }), // live tail of a
    row('edge', 'b', { pnl: '5', ret: '0.05', promised_met: true, scored_at: '2026-12-07T09:00:00Z',
      legs: [{ marketId: 'm1', side: 'YES', won: true, closedTime: '2026-12-06 10:00:00+00' }] }),
    row('edge', 'c', { status: 'void', reason: 'not_clean_outcome', pnl: null, ret: null, paid: null, promised_met: null }),
    row('edge', 'd', { status: 'excluded', reason: 'classifier bug', pnl: '9', ret: '0.9' }),
    row('calibration', 'f', { won: true, promised_met: null, ret: '0.25', pnl: '20',
      legs: [{ marketId: 'mcf', side: 'NO', won: true, closedTime: '2026-12-04 10:00:00+00' }] }),
    row('edge', 'g', { basis: 'anchor', pnl: '-3', ret: '-0.03', promised_met: false, legs: [], won: null }),
  ];
  return { scores, logs, nowMs: NOW };
}

test('F2: not-counted note has no date dependency and no TBD; RECORD_FLIP_LOG_FROM is gone', () => {
  assert.equal(NOT_COUNTED_NOTE,
    'Signals whose tradable flip or $1 crossing happened before this logging change went live left no event and are listed here.');
  assert.doesNotMatch(NOT_COUNTED_NOTE, /TBD/);
  assert.equal('RECORD_FLIP_LOG_FROM' in recordFormat, false);
});

test('F2: the page source renders no TBD and no RECORD_FLIP_LOG_FROM', async () => {
  const { readFileSync } = await import('node:fs');
  // the page body lives in components/record/TrackRecordView.tsx since PR 5.0 (the UI gallery renders it)
  const page = readFileSync(new URL('../app/(record)/track-record/page.tsx', import.meta.url), 'utf8');
  const src = readFileSync(new URL('../components/record/TrackRecordView.tsx', import.meta.url), 'utf8')
    + readFileSync(new URL('../components/record/TrackRecord.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page + src, /TBD|RECORD_FLIP_LOG_FROM/);
  assert.match(page, /<TrackRecordView /);
  assert.match(src, /NOT_COUNTED_NOTE/);
  assert.match(src, /RECORD_LEAD/); // PR 5.7 header (plan 10.6)
});

test('M6: sub-line lead copy', () => {
  assert.equal(RECORD_SUB_LEAD, 'Every signal we published as tradable (≥ $1), scored at its first qualifying quote.');
});

test('M4: binInterval is null when lo or hi is unknown (no fabricated bar)', () => {
  assert.deepEqual(binInterval({ rate: 0.19, lo: 0.16, hi: 0.22 }), { lo: 0.16, hi: 0.22 });
  assert.equal(binInterval({ rate: 0.19, lo: null, hi: 0.22 }), null);
  assert.equal(binInterval({ rate: 0.19, lo: 0.16, hi: null }), null);
  assert.equal(binInterval({ rate: null, lo: null, hi: null }), null);
});

test('M7: each row carries the qualifying event booksSha256 and a verify title with both hashes', () => {
  const f = fixture();
  f.logs[0] = log('edge', 'a', [ev(1, edgePayload('a', { booksSha256: 'cd'.repeat(32) }))]);
  const a = buildTrackRecord(f).scored.find((r) => r.signalId === hex('a'));
  assert.equal(a.booksSha256, 'cd'.repeat(32));
  assert.equal(a.verifyTitle, `resolution sha256 ${'ab'.repeat(32)} · qualifying quote books sha256 ${'cd'.repeat(32)}`);
  const b = buildTrackRecord(fixture()).scored.find((r) => r.signalId === hex('b'));
  assert.equal(b.booksSha256, null);
  assert.equal(b.verifyTitle, `resolution sha256 ${'ab'.repeat(32)} · qualifying quote books sha256 not logged`);
});

test('M8: a missing signal_scores table is flagged, not shown as Collecting', () => {
  assert.equal(TABLE_MISSING_NOTE, 'Record table not set up yet (migration 0021).');
  assert.equal(buildTrackRecord({ scores: [], logs: [], tableMissing: true }).tableMissing, true);
  assert.equal(buildTrackRecord({ scores: [], logs: [] }).tableMissing, false);
});

test('F1: anchor row of a signal that later qualified is history (not in not-counted), qualified row is listed', () => {
  nextId = 100;
  const logs = [log('edge', 'q', [ev(1, edgePayload('q', { tradable: false })), ev(2, edgePayload('q'), 'resized')], 1)];
  const scores = [row('edge', 'q', { basis: 'anchor', status: 'excluded', reason: 'wash' }),
    row('edge', 'q', { event_seq: 2, status: 'excluded', reason: 'wash' })];
  const v = buildTrackRecord({ scores, logs });
  assert.deepEqual(v.notCounted, []);
  assert.deepEqual(v.scored.map((r) => [r.basis, r.status]), [['qualified', 'excluded']]);
  assert.equal(v.guaranteed.scored, 0);
  assert.equal(v.guaranteed.excluded, 1);
});

test('cards from a mixed fixture: scored, promised met, open, void, excluded, kept apart', () => {
  const v = buildTrackRecord(fixture());
  const g = v.guaranteed;
  assert.equal(g.scored, 2); // a (live tail only) + b; void and excluded are not scored
  assert.deepEqual(g.promisedMetOrWon, [2, 2]);
  assert.equal(g.open, 1); // e
  assert.equal(g.void, 1);
  assert.equal(g.excluded, 1);
  assert.deepEqual(g.excludedReasons, [{ reason: 'classifier bug', n: 1 }]);
  assert.equal(g.awaiting, null); // needs gamma; not derivable from stored rows
  assert.deepEqual(g.byFamily, [{ family: 'exclusive', scored: 1 }, { family: 'threshold', scored: 1 }]);
  const s = v.statistical;
  assert.equal(s.scored, 1);
  assert.deepEqual(s.promisedMetOrWon, [1, 1]);
  assert.equal(s.open, 0);
  assert.equal(s.void, 0);
  assert.equal(s.medianReturn, 0.25);
  assert.equal(v.lastScoredAt, '2026-12-07T09:00:00Z');
});

test('median return ignores void, excluded, superseded and anchor rows', () => {
  const v = buildTrackRecord(fixture());
  // live qualified scored edge returns: a 0.02, b 0.05 (old -0.5, excluded 0.9, anchor -0.03 ignored)
  assert.equal(v.guaranteed.medianReturn, 0.035);
});

test('no field outside per-row entries is a dollar amount summed across rows (O4)', () => {
  const v = buildTrackRecord(fixture());
  assert.deepEqual(Object.keys(v).sort(),
    ['binsHeld', 'guaranteed', 'lastScoredAt', 'missingDisplay', 'notCounted', 'notCountedLogged', 'scored', 'statistical', 'tableMissing']);
  const cardKeys = ['alpha', 'awaiting', 'byFamily', 'byMonth', 'excluded', 'excludedReasons', 'hitRate', 'medianReturn', 'open',
    'promisedMetOrWon', 'scored', 'verdict', 'void'];
  assert.deepEqual(Object.keys(v.guaranteed).sort(), cardKeys);
  assert.deepEqual(Object.keys(v.statistical).sort(), cardKeys);
  const money = /pnl|paid|cost|fee|usd|total|sum|dollar/i;
  const walk = (o, path) => {
    if (Array.isArray(o)) return o.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (o && typeof o === 'object') {
      for (const [k, x] of Object.entries(o)) {
        assert.ok(!money.test(k), `aggregate key ${path}.${k} looks like a dollar sum`);
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk({ guaranteed: v.guaranteed, statistical: v.statistical, binsHeld: v.binsHeld, lastScoredAt: v.lastScoredAt }, 'v');
});

test('scored table: live qualified rows incl. void and excluded, newest first; anchors go to not counted', () => {
  const v = buildTrackRecord(fixture());
  assert.deepEqual(v.scored.map((r) => r.signalId[0]), ['b', 'd', 'c', 'a', 'f']);
  const c = v.scored.find((r) => r.signalId === hex('c'));
  assert.equal(c.status, 'void');
  assert.equal(c.reason, 'not_clean_outcome');
  assert.equal(c.pnl, null);
  const d = v.scored.find((r) => r.signalId === hex('d'));
  assert.equal(d.status, 'excluded');
  assert.equal(d.pnl, 9); // would-be P&L shown
  const a = v.scored.find((r) => r.signalId === hex('a'));
  assert.equal(a.pnl, 1.8); // numeric strings become numbers; live tail only
  assert.equal(a.href, `/edge/${hex('a')}`);
  assert.equal(a.label, 'Event a');
  assert.equal(a.sha, 'ab'.repeat(32));
  assert.equal(a.shaShort, 'abababababab');
  const f = v.scored.find((r) => r.signalId === hex('f'));
  assert.equal(f.href, '/calibration/mcf');
  assert.equal(f.label, 'Will f happen?');
  assert.equal(f.won, true);
  assert.equal(v.notCountedLogged, 2); // g and h never qualified
  assert.deepEqual(v.notCounted.map((r) => r.signalId), [hex('g')]);
  assert.equal(v.notCounted[0].basis, 'anchor');
});

test('excluded row with no would-be score yet keeps pnl null', () => {
  const fx = fixture();
  fx.scores.push(row('edge', 'e', { status: 'excluded', reason: 'bug', pnl: null, ret: null, legs: [], resolution_sha256: null }));
  const v = buildTrackRecord(fx);
  assert.equal(v.guaranteed.open, 0); // e now has a live qualified row
  assert.equal(v.guaranteed.excluded, 2);
  const e = v.scored.find((r) => r.signalId === hex('e'));
  assert.equal(e.pnl, null);
  assert.equal(e.shaShort, null);
});

test('binsHeld: one row per (binsVersion, binKey), predicted from the payload bin, observed YES rate', () => {
  nextId = 1;
  const logs = [
    log('calibration', '1', [ev(1, calPayload('1'))]),
    log('calibration', '2', [ev(1, calPayload('2', { side: 'YES' }))]),
    log('calibration', '3', [ev(1, calPayload('3', { binsVersion: 'bv2', bin: { n: 2000, rate: 0.2, lo: 0.18, hi: 0.23 } }))]),
    log('calibration', '4', [ev(1, calPayload('4'))]), // void: not resolved, not in observed
  ];
  const scores = [
    row('calibration', '1', { won: true, legs: [{ side: 'NO', won: true }] }), // NO won => YES rate 0
    row('calibration', '2', { won: true, legs: [{ side: 'YES', won: true }] }), // YES won
    row('calibration', '3', { won: false, legs: [{ side: 'NO', won: false }] }), // YES happened
    row('calibration', '4', { status: 'void', reason: 'not_clean_outcome', won: null, pnl: null }),
  ];
  const v = buildTrackRecord({ scores, logs, nowMs: NOW });
  assert.deepEqual(v.binsHeld, [
    // observed lo/hi = Wilson 95% (test/record-metrics.test.js); meanAsk = implied YES of cost/shares 98/100 (YES 0.98,
    // NO 1 − 0.98), averaged per bin
    { binsVersion: 'bv1', binKey: 'sports|1|H1', predicted: { rate: 0.19, lo: 0.16, hi: 0.22 },
      observed: { k: 1, n: 2, rate: 0.5, lo: 0.094531, hi: 0.905469 }, meanAsk: 0.5 },
    { binsVersion: 'bv2', binKey: 'sports|1|H1', predicted: { rate: 0.2, lo: 0.18, hi: 0.23 },
      observed: { k: 1, n: 1, rate: 1, lo: 0.206549, hi: 1 }, meanAsk: 0.02 },
  ]);
});

test('empty input: all counts 0, medians null, nothing listed', () => {
  const v = buildTrackRecord({ scores: [], logs: [], nowMs: NOW });
  for (const c of [v.guaranteed, v.statistical]) {
    assert.equal(c.scored, 0);
    assert.deepEqual(c.promisedMetOrWon, [0, 0]);
    assert.equal(c.medianReturn, null);
    assert.equal(c.open, 0);
    assert.equal(c.void, 0);
    assert.equal(c.excluded, 0);
  }
  assert.deepEqual(v.binsHeld, []);
  assert.deepEqual(v.scored, []);
  assert.deepEqual(v.notCounted, []);
  assert.equal(v.notCountedLogged, 0);
  assert.equal(v.lastScoredAt, null);
});

test('row label: eventTitle, else first leg question (edge) / question (calibration), never "undefined"', () => {
  assert.equal(rowLabel('edge', { eventTitle: 'Fed decision', legs: legs2 }), 'Fed decision');
  assert.equal(rowLabel('edge', { legs: legs2 }), 'BTC above $110k on Dec 31?');
  assert.equal(rowLabel('calibration', { question: 'Lakers win?' }), 'Lakers win?');
  assert.equal(rowLabel('edge', null, 'abcdef0123456789'), 'edge abcdef01');
  assert.equal(rowLabel('edge', { legs: [] }, 'abcdef0123456789'), 'edge abcdef01');
  // label falls back through buildTrackRecord too
  nextId = 1;
  const logs = [log('edge', 'z', [ev(1, edgePayload('z', { eventTitle: undefined }))])];
  const v = buildTrackRecord({ scores: [row('edge', 'z')], logs, nowMs: NOW });
  assert.equal(v.scored[0].label, 'BTC above $110k on Dec 31?');
});

test('pageSlice: clamps the page and reports the page count', () => {
  const rows = Array.from({ length: RECORD_PAGE_SIZE + 3 }, (_, i) => i);
  assert.deepEqual(pageSlice(rows, 1).rows.length, RECORD_PAGE_SIZE);
  assert.deepEqual(pageSlice(rows, 2), { rows: [RECORD_PAGE_SIZE, RECORD_PAGE_SIZE + 1, RECORD_PAGE_SIZE + 2], page: 2, pages: 2 });
  assert.equal(pageSlice(rows, 99).page, 2);
  assert.equal(pageSlice(rows, 'x').page, 1);
  assert.deepEqual(pageSlice([], 1), { rows: [], page: 1, pages: 1 });
});
