// test/verify-scores-checks.test.js — pure checks behind scripts/verify-scores.mjs. No network, no env.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/edges/detect.js';
import { scoreSignal } from '../core/record/score.js';
import { toRow } from '../lib/record-store.mjs';
import {
  checkScoreRow, checkQualifying, checkUnscored, awaitingList, summaryLine, checkDuplicates, liveCounts, evaluateCandidates, checkLogCounts, checkCountAtLeast,
  EMPTY_LEGS_SHA256, UNSCORED_MAX_MS, checkExclusionCarried,
} from '../lib/verify-scores-checks.mjs';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const gammaTime = (ms) => new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, '+00');

const edgePayload = (extra = {}) => ({ id: 'e', tradable: true, net: 5, shares: 10, perShareCost: 0.9, gross: 5.1, payout: 1,
  legs: [{ marketId: 'm1', token: 'y1', side: 'YES' }, { marketId: 'm2', token: 'n2', side: 'NO' }], ...extra });
const calPayload = (extra = {}) => ({ kind: 'calibration', tradable: true, evPerShare: 0.2, shares: 50, perShareCost: 0.4,
  perShareFee: 0.01, marketId: 'm3', token: 't3', side: 'YES', ...extra });
const final = (id, prices, closedMs = NOW - 3 * DAY) => ({ id, closed: true, umaResolutionStatus: 'resolved',
  outcomes: '["Yes","No"]', outcomePrices: prices, closedTime: gammaTime(closedMs) });
const proposed = (id, closedMs) => ({ id, closed: true, umaResolutionStatus: 'proposed', outcomes: '["Yes","No"]',
  outcomePrices: '["1","0"]', closedTime: gammaTime(closedMs) });
const markets = (...ms) => new Map(ms.map((m) => [m.id, m]));
const bothFinal = () => markets(final('m1', '["1","0"]'), final('m2', '["1","0"]'));

// a stored row the way PostgREST returns it: numeric money as strings, id as number
function stored(kind, payload, mk, over = {}) {
  const r = toRow({ kind, signalId: 'a', basis: 'qualified', eventSeq: 3, result: scoreSignal(kind, payload, mk) });
  const str = (v) => (v == null ? v : String(v));
  return { id: 1, ...r, shares: str(r.shares), cost: str(r.cost), fees: str(r.fees), paid: str(r.paid), pnl: str(r.pnl),
    ret: str(r.ret), scored_at: '2026-12-05T00:00:00Z', ...over };
}
const sha = (s) => createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- checkScoreRow

test('scored edge row replays clean (numeric strings within tolerance)', () => {
  const row = stored('edge', edgePayload(), bothFinal());
  assert.equal(row.status, 'scored');
  assert.deepEqual(checkScoreRow(row, edgePayload(), bothFinal()).failures, []);
});

test('scored calibration row replays clean; 1e-7 drift tolerated', () => {
  const mk = markets(final('m3', '["0","1"]'));
  const row = stored('calibration', calPayload(), mk);
  row.pnl = String(Number(row.pnl) + 1e-7);
  assert.deepEqual(checkScoreRow(row, calPayload(), mk).failures, []);
});

test('numeric mismatch -> failure naming the column', () => {
  const row = stored('edge', edgePayload(), bothFinal(), { pnl: '123.45' });
  const f = checkScoreRow(row, edgePayload(), bothFinal()).failures;
  assert.equal(f.length, 1);
  assert.match(f[0], /pnl/);
  assert.doesNotMatch(f[0], /resolution changed/);
});

test('boolean mismatch (promised_met) -> failure', () => {
  const row = stored('edge', edgePayload(), bothFinal(), { promised_met: false });
  assert.match(checkScoreRow(row, edgePayload(), bothFinal()).failures.join('\n'), /promised_met/);
});

test('status mismatch -> failure', () => {
  const row = stored('edge', edgePayload(), bothFinal(), { status: 'void' });
  assert.match(checkScoreRow(row, edgePayload(), bothFinal()).failures.join('\n'), /status void != replay scored/);
});

test('stored hash not the hash of the stored legs -> failure', () => {
  const row = stored('edge', edgePayload(), bothFinal(), { resolution_sha256: 'f'.repeat(64) });
  assert.match(checkScoreRow(row, edgePayload(), bothFinal()).failures.join('\n'), /resolution_sha256/);
});

test('gamma changed since scoring -> "resolution changed — correction needed"', () => {
  const row = stored('edge', edgePayload(), bothFinal());
  const now = markets(final('m1', '["0","1"]'), final('m2', '["1","0"]'));
  const f = checkScoreRow(row, edgePayload(), now).failures;
  assert.equal(f.length, 1);
  assert.match(f[0], /resolution changed — correction needed/);
});

test('scored row whose leg is no longer final -> resolution changed', () => {
  const row = stored('edge', edgePayload(), bothFinal());
  const now = markets(final('m1', '["1","0"]')); // m2 absent from gamma closed => open
  assert.match(checkScoreRow(row, edgePayload(), now).failures.join('\n'), /resolution changed — correction needed/);
});

test('void row replays clean; void with money -> failure', () => {
  const mk = markets(final('m1', '["0.5","0.5"]'), final('m2', '["1","0"]'));
  const row = stored('edge', edgePayload(), mk);
  assert.equal(row.status, 'void');
  assert.deepEqual(checkScoreRow(row, edgePayload(), mk).failures, []);
  assert.match(checkScoreRow({ ...row, pnl: '1' }, edgePayload(), mk).failures.join('\n'), /pnl/);
});

test('missing payload -> failure, no throw', () => {
  const row = stored('edge', edgePayload(), bothFinal());
  assert.match(checkScoreRow(row, null, bothFinal()).failures.join('\n'), /no opened\/resized event/);
});

test('superseded row: only self-consistency (hash of stored legs), no gamma replay', () => {
  const row = stored('edge', edgePayload(), bothFinal());
  const now = markets(final('m1', '["0","1"]'), final('m2', '["1","0"]'));
  assert.deepEqual(checkScoreRow(row, edgePayload(), now, { superseded: true }).failures, []);
  const bad = { ...row, resolution_sha256: 'f'.repeat(64) };
  assert.match(checkScoreRow(bad, edgePayload(), now, { superseded: true }).failures.join('\n'), /resolution_sha256/);
});

test('M3: gamma metadata changed but the outcome is identical -> AMBER, not a failure', () => {
  const row = stored('edge', edgePayload(), bothFinal());
  const meta = markets({ ...final('m1', '["1","0"]'), closedTime: gammaTime(NOW - 2 * DAY), resolutionStatus: 'resolved' },
    { ...final('m2', '["1","0"]'), outcomes: '["Yes", "No"]' });
  const r = checkScoreRow(row, edgePayload(), meta);
  assert.deepEqual(r.failures, []);
  assert.equal(r.amber.length, 1);
  assert.match(r.amber[0], /metadata changed, outcome identical/);
});

test('M3: a changed outcome stays FAIL "resolution changed — correction needed" (no amber)', () => {
  const row = stored('edge', edgePayload(), bothFinal());
  const r = checkScoreRow(row, edgePayload(), markets({ ...final('m1', '["0","1"]'), closedTime: gammaTime(NOW - 2 * DAY) }, final('m2', '["1","0"]')));
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /resolution changed — correction needed/);
  assert.deepEqual(r.amber, []);
  // void <-> final is an outcome change too
  const v = checkScoreRow(row, edgePayload(), markets(final('m1', '["0.5","0.5"]'), final('m2', '["1","0"]')));
  assert.match(v.failures.join('\n'), /resolution changed — correction needed/);
});

test('M3: excluded row with would-be numbers: metadata-only change -> AMBER', () => {
  const row = stored('edge', edgePayload(), bothFinal(), { status: 'excluded', reason: 'operator: x' });
  const meta = markets({ ...final('m1', '["1","0"]'), umaResolutionStatus: null, resolutionStatus: 'resolved' }, final('m2', '["1","0"]'));
  const r = checkScoreRow(row, edgePayload(), meta);
  assert.deepEqual(r.failures, []);
  assert.match(r.amber.join('\n'), /metadata changed, outcome identical/);
});

// excluded rows: not replayed for status; numbers must be honest
test('pre-resolution exclusion: legs [] + empty-legs hash + null money passes even with open legs', () => {
  assert.equal(EMPTY_LEGS_SHA256, sha(canonicalJson([])));
  const row = { id: 5, kind: 'edge', signal_id: 'a', basis: 'qualified', event_seq: 3, status: 'excluded', reason: 'operator: stale book',
    legs: [], resolution_sha256: EMPTY_LEGS_SHA256, shares: null, cost: null, fees: null, paid: null, pnl: null, ret: null,
    promised_met: null, won: null, supersedes: null };
  assert.deepEqual(checkScoreRow(row, edgePayload(), new Map()).failures, []);
  assert.match(checkScoreRow({ ...row, resolution_sha256: 'a'.repeat(64) }, edgePayload(), new Map()).failures.join('\n'), /empty-legs hash/);
  assert.match(checkScoreRow({ ...row, pnl: '3' }, edgePayload(), new Map()).failures.join('\n'), /pnl/);
  assert.match(checkScoreRow({ ...row, reason: null }, edgePayload(), new Map()).failures.join('\n'), /reason/);
});

test('excluded row with would-be P&L: numbers must equal the fresh score', () => {
  const row = stored('edge', edgePayload(), bothFinal(), { status: 'excluded', reason: 'operator: x', supersedes: 4 });
  assert.deepEqual(checkScoreRow(row, edgePayload(), bothFinal()).failures, []);
  assert.match(checkScoreRow({ ...row, pnl: '999' }, edgePayload(), bothFinal()).failures.join('\n'), /pnl/);
});

// ---------------------------------------------------------------- checkQualifying

const ev = (seq, payload, kind = 'opened') => ({ seq, kind, payload });
test('qualified row on the earliest counted event passes; wrong event_seq fails', () => {
  const events = [ev(1, edgePayload({ tradable: false })), ev(4, edgePayload(), 'resized'), ev(7, edgePayload(), 'resized')];
  const row = { kind: 'edge', signal_id: 'a', basis: 'qualified', event_seq: 4 };
  assert.deepEqual(checkQualifying(row, events).failures, []);
  assert.match(checkQualifying({ ...row, event_seq: 7 }, events).failures.join('\n'), /event_seq 7 != qualifying seq 4/);
});

test('qualifying: unsorted input is sorted first; no qualifying event -> failure', () => {
  const events = [ev(9, edgePayload(), 'resized'), ev(2, edgePayload())];
  assert.deepEqual(checkQualifying({ kind: 'edge', signal_id: 'a', basis: 'qualified', event_seq: 2 }, events).failures, []);
  const dust = [ev(2, edgePayload({ net: 0.5 }))];
  assert.match(checkQualifying({ kind: 'edge', signal_id: 'a', basis: 'qualified', event_seq: 2 }, dust).failures.join('\n'), /no qualifying event/);
});

test('anchor row: event_seq must equal the anchor seq', () => {
  const events = [ev(2, edgePayload({ tradable: false }))];
  const row = { kind: 'edge', signal_id: 'a', basis: 'anchor', event_seq: 2 };
  assert.deepEqual(checkQualifying(row, events, 2).failures, []);
  assert.match(checkQualifying({ ...row, event_seq: 3 }, events, 2).failures.join('\n'), /anchor seq 2/);
});

test('F1: anchor row of a signal that later qualified is history, not a failure (event_seq still = anchor seq)', () => {
  const events = [ev(2, edgePayload({ tradable: false })), ev(5, edgePayload(), 'resized')];
  const row = { kind: 'edge', signal_id: 'a', basis: 'anchor', event_seq: 2 };
  assert.deepEqual(checkQualifying(row, events, 2).failures, []);
  assert.match(checkQualifying({ ...row, event_seq: 5 }, events, 2).failures.join('\n'), /event_seq 5 != anchor seq 2/);
});

test('F1: anchor-basis exclusion whose qualified live row is not excluded -> failure', () => {
  const t = (rows) => new Map(rows.map((r) => [`${r.kind}|${r.signal_id}|${r.basis}`, r]));
  const anEx = { id: 4, kind: 'edge', signal_id: 'a', basis: 'anchor', status: 'excluded', reason: 'wash' };
  const qScored = { id: 9, kind: 'edge', signal_id: 'a', basis: 'qualified', status: 'scored', reason: null };
  const f = checkExclusionCarried(t([anEx, qScored])).failures;
  assert.equal(f.length, 1);
  assert.match(f[0], /edge\|a\|qualified #9.*anchor-basis exclusion #4.*not excluded/);
  assert.deepEqual(checkExclusionCarried(t([anEx, { ...qScored, status: 'excluded', reason: 'wash' }])).failures, []);
  assert.deepEqual(checkExclusionCarried(t([anEx])).failures, []); // no qualified row yet: the scorer writes it
  assert.deepEqual(checkExclusionCarried(t([{ ...anEx, status: 'scored' }, qScored])).failures, []);
});

test('M1 (D20): events but no anchor row and no qualifying event -> gate failure line', () => {
  const r = checkUnscored(evaluateCandidates([{ kind: 'edge', signalId: 'z', events: [ev(3, edgePayload({ tradable: false }))], anchorSeq: null }],
    new Map(), bothFinal(), NOW), bothFinal(), NOW, null);
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /edge\|z: .*no anchor/);
});

test('F1: an inherited (carried) exclusion candidate with open legs is not counted open', () => {
  const live = new Map([['edge|a|anchor', { id: 4, status: 'excluded', pnl: null, reason: 'w', legCount: 0 }]]);
  const logs = [{ kind: 'edge', signalId: 'a', events: [ev(2, edgePayload({ tradable: false })), ev(5, edgePayload(), 'resized')], anchorSeq: 2 }];
  const r = checkUnscored(evaluateCandidates(logs, live, new Map(), NOW), new Map(), NOW, null);
  assert.deepEqual(r.failures, []);
  assert.equal(r.open, 0);
});

// ---------------------------------------------------------------- checkUnscored / awaitingList

const log = (signalId, events, anchorSeq = null, kind = 'edge') => ({ kind, signalId, events, anchorSeq });
const unscored = (logs, live, mk, nowMs, at) => checkUnscored(evaluateCandidates(logs, live, mk, nowMs), mk, nowMs, at);
const awaiting = (logs, live, mk) => awaitingList(evaluateCandidates(logs, live, mk, NOW), mk);

test('all legs final, no live row, newest closedTime 25 h ago -> failure', () => {
  const mk = markets(final('m1', '["1","0"]', NOW - 30 * HOUR), final('m2', '["1","0"]', NOW - 25 * HOUR));
  const r = unscored([log('a', [ev(3, edgePayload())], 3)], new Map(), mk, NOW, '2026-12-07T11:00:00Z');
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /edge\|a\|qualified/);
  assert.match(r.failures[0], /unscored/);
});

test('all legs final but newest closed 23 h ago -> not a failure (threshold 24 h)', () => {
  assert.equal(UNSCORED_MAX_MS, 24 * HOUR);
  const mk = markets(final('m1', '["1","0"]', NOW - 30 * HOUR), final('m2', '["1","0"]', NOW - 23 * HOUR));
  const r = unscored([log('a', [ev(3, edgePayload())], 3)], new Map(), mk, NOW, null);
  assert.deepEqual(r.failures, []);
});

test('live row present -> not unscored; open legs -> not unscored, counted open', () => {
  const live = new Map([['edge|a|qualified', { id: 1, status: 'scored', pnl: 1, reason: null, legCount: 2 }]]);
  assert.deepEqual(unscored([log('a', [ev(3, edgePayload())], 3)], live, bothFinal(), NOW, null).failures, []);
  const r = unscored([log('b', [ev(3, edgePayload())], 3)], new Map(), markets(final('m1', '["1","0"]')), NOW, null);
  assert.deepEqual(r.failures, []);
  assert.equal(r.open, 1);
});

test('pending exclusion with all legs final > 24 h -> failure (would-be P&L never written)', () => {
  const live = new Map([['edge|a|qualified', { id: 1, status: 'excluded', pnl: null, reason: 'x', legCount: 0 }]]);
  const r = unscored([log('a', [ev(3, edgePayload())], 3)], live, bothFinal(), NOW, null);
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /excluded/);
});

test('awaiting (closed > 7 days, not settled) -> INFO lines, never failures', () => {
  const mk = markets(proposed('m1', NOW - 8 * DAY), final('m2', '["1","0"]'));
  const logs = [log('a', [ev(3, edgePayload())], 3)];
  const r = unscored(logs, new Map(), mk, NOW, null);
  assert.deepEqual(r.failures, []);
  assert.equal(r.awaiting, 1);
  const lines = awaiting(logs, new Map(), mk);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^AMBER/);
  assert.match(lines[0], /edge\|a\|qualified/);
  assert.deepEqual(awaiting(logs, new Map(), markets(proposed('m1', NOW - 2 * DAY))), []);
});

test('anchor seq with no event -> failure', () => {
  const r = unscored([log('a', [ev(3, edgePayload({ tradable: false }))], 9)], new Map(), bothFinal(), NOW, null);
  assert.match(r.failures.join('\n'), /anchor seq 9 has no event/);
});

// ---------------------------------------------------------------- duplicates, counts, summary

test('checkDuplicates: two live rows for one key -> failure', () => {
  assert.deepEqual(checkDuplicates([]).failures, []);
  assert.match(checkDuplicates([{ key: 'edge|a|qualified', ids: [1, 2] }]).failures[0], /edge\|a\|qualified.*1, 2/);
});

test('liveCounts: by basis; excluded rows are skipped by the replay but counted', () => {
  const tails = new Map([
    ['edge|a|qualified', { basis: 'qualified', status: 'scored' }], ['edge|b|qualified', { basis: 'qualified', status: 'void' }],
    ['edge|c|qualified', { basis: 'qualified', status: 'excluded' }], ['edge|d|anchor', { basis: 'anchor', status: 'scored' }],
  ]);
  assert.deepEqual(liveCounts(tails), { qualified: { scored: 1, void: 1, excluded: 1 }, anchor: { scored: 1, void: 0, excluded: 0 } });
});

test('M2: summaryLine splits counts by basis', () => {
  const c = { qualified: { scored: 3, void: 1, excluded: 2, open: 4 }, anchor: { scored: 5, void: 0, excluded: 1, open: 2 }, awaiting: 1 };
  assert.equal(summaryLine({ failures: [], ...c }),
    'PASS (qualified: 3 scored, 1 void, 2 excluded, 4 open · anchor: 5 scored, 0 void, 1 excluded, 2 open, 1 awaiting)');
  assert.equal(summaryLine({ failures: ['x', 'y'], ...c }),
    'FAIL (2 check(s) failed; qualified: 3 scored, 1 void, 2 excluded, 4 open · anchor: 5 scored, 0 void, 1 excluded, 2 open, 1 awaiting)');
});

test('M2: checkUnscored splits open by basis', () => {
  const logs = [log('q', [ev(3, edgePayload())], 3), log('n', [ev(4, edgePayload({ tradable: false }))], 4)];
  const r = unscored(logs, new Map(), new Map(), NOW, null);
  assert.deepEqual(r.openByBasis, { qualified: 1, anchor: 1 });
  assert.equal(r.open, 2);
});

// ---------------------------------------------------------------- script is read-only by construction

test('scripts/verify-scores.mjs: guarded client, no mutating calls, rpc only record_counts, D19 recipes name 0021 and 0024', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../scripts/verify-scores.mjs', import.meta.url), 'utf8');
  assert.match(src, /const sr = readOnlyGuard\(createClient\(url, serviceKey, \{ auth: \{ persistSession: false \}, global: \{ fetch: metered \} \}\), true, \{ allowRpc: \['record_counts'\] \}\);/);
  assert.equal((src.match(/createClient\(/g) ?? []).length, 1);
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete|rpc)\(/);
  assert.doesNotMatch(src, /insertScores|insertDisplays|backfillDisplays/);
  assert.match(src, /0021_signal_scores\.sql/);
  assert.match(src, /0024_signal_score_display\.sql/);
  assert.match(src, /process\.exit\(2\)/);
  assert.match(src, /count: 'exact'/);
  // DQ P0-5: no whole-log full-payload read; light keyset log + full payloads by seq only
  assert.doesNotMatch(src, /readSignalLogs\b(?!Light|After)/);
  assert.match(src, /readSignalLogsLight\(sr\)/);
  assert.match(src, /readFullPayloads\(/);
});

test('candidate leg without marketId -> failure, not open forever', () => {
  const p = edgePayload({ legs: [{ marketId: 'm1', token: 'y1', side: 'YES' }, { token: 'n2', side: 'NO' }] });
  const r = unscored([log('a', [ev(3, p)], 3)], new Map(), bothFinal(), NOW, null);
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /malformed payload: 1 leg marketId\(s\) for 2 leg\(s\)/);
  assert.equal(r.open, 0);
});

test('checkLogCounts: paged >= exact (count taken first, tables only grow); missing optional table = 0', () => {
  assert.deepEqual(checkLogCounts([
    { table: 'edge_events', exact: 3, paged: 3 }, { table: 'edge_events', exact: 3, paged: 4 },
    { table: 'calibration_events', exact: null, paged: 0, missing: true },
  ]).failures, []);
  const f = checkLogCounts([{ table: 'edge_anchors', exact: 1500, paged: 1000 }]).failures;
  assert.equal(f.length, 1);
  assert.match(f[0], /edge_anchors: paged total 1000 < exact count 1500/);
  assert.match(checkLogCounts([{ table: 'edge_events', exact: null, paged: 0 }]).failures[0], /exact count unavailable/);
});

test('signal_scores count: exact 3 / paged 4 passes (scorer inserted mid-run); 1500 / 1000 fails', () => {
  assert.deepEqual(checkCountAtLeast('signal_scores', 3, 4).failures, []);
  assert.deepEqual(checkLogCounts([{ table: 'signal_scores', exact: '3', paged: 3 }]).failures, []);
  assert.match(checkCountAtLeast('signal_scores', 1500, 1000).failures[0], /signal_scores: paged total 1000 < exact count 1500/);
});

// ---- dev schema-probe fixture (owner ruling R14) ----
import { SCHEMA_PROBE_EDGE_ID } from '../lib/probe-fixtures.mjs';

test('R14: evaluateCandidates skips the schema-probe fixture with a note, no failure', () => {
  const logs = [{ kind: 'edge', signalId: SCHEMA_PROBE_EDGE_ID, events: [ev(2709, { id: 'verify-1', shares: 1 })], anchorSeq: 2709 }];
  const r = evaluateCandidates(logs, new Map(), new Map(), NOW);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.out, []);
  assert.deepEqual(r.notes, [`1 schema-probe test fixture skipped (edge|${SCHEMA_PROBE_EDGE_ID})`]);
});

// ---------------------------------------------------------------- display rows + record_counts() (migration 0024)
import { checkDisplays, diffCounts } from '../lib/verify-scores-checks.mjs';
import { buildDisplay } from '../lib/record-display.mjs';

test('checkDisplays: equal rows pass; a drifted row, an orphan and a row without its event fail; missing rows are counted', () => {
  const payload = { eventTitle: 'E', family: 'f', legs: [{ question: 'Q?' }], booksSha256: 'b' };
  const rows = [1, 2, 3, 4].map((id) => ({ id, kind: 'edge', signal_id: `s${id}`, basis: 'qualified', event_seq: id, legs: [{ closedTime: '2026-12-03 10:00:00+00' }] }));
  const pay = (r) => (r.id === 3 ? null : payload);
  const ok = new Map([[1, buildDisplay(rows[0], payload)], [2, buildDisplay(rows[1], payload)]]);
  const good = checkDisplays(rows, ok, pay);
  assert.deepEqual(good.failures, []);
  assert.equal(good.checked, 2);
  assert.equal(good.missing, 2);
  const bad = new Map([...ok, [2, { ...ok.get(2), eventTitle: 'rewritten' }], [3, { v: 1 }], [99, { v: 1 }]]);
  const r = checkDisplays(rows, bad, pay);
  assert.equal(r.failures.length, 3);
  assert.match(r.failures.join('\n'), /#2: display row != recomputed display/);
  assert.match(r.failures.join('\n'), /#3: display row exists but no opened\/resized event/);
  assert.match(r.failures.join('\n'), /signal_score_display #99: no signal_scores row/);
});

test('diffCounts: every count and the anchor key set must match; null JS fields are skipped', () => {
  const a = { edgeOpen: 1, calibrationOpen: 2, notCountedLogged: 3, missingDisplay: 4, countedAnchorKeys: ['edge|a', 'edge|b'] };
  assert.deepEqual(diffCounts(a, { ...a, countedAnchorKeys: ['edge|b', 'edge|a'] }), []);
  assert.deepEqual(diffCounts(a, { ...a, missingDisplay: null }), []);
  const d = diffCounts(a, { ...a, edgeOpen: 2, countedAnchorKeys: ['edge|a'] });
  assert.equal(d.length, 2);
  assert.match(d[0], /edgeOpen: rpc 1 != js 2/);
  assert.match(d[1], /countedAnchorKeys/);
});

test('readOnlyGuard allowRpc: only the named read-only function reaches the client', async () => {
  const { readOnlyGuard } = await import('../scripts/verify-edges-schema.mjs');
  const calls = [];
  const client = { from: () => ({}), rpc: (n) => { calls.push(n); return 'ok'; } };
  const g = readOnlyGuard(client, true, { allowRpc: ['record_counts'] });
  assert.equal(g.rpc('record_counts'), 'ok');
  assert.throws(() => g.rpc('grants_report'), /rpc grants_report refused/);
  assert.throws(() => readOnlyGuard(client, true).rpc('record_counts'), /refused/);
  assert.deepEqual(calls, ['record_counts']);
});
