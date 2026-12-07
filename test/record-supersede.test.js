// test/record-supersede.test.js — O7 pure builder + arg parsing (no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSupersede, parseSupersedeArgs, EMPTY_LEGS_SHA256 } from '../lib/record-supersede.mjs';
import { toRow } from '../lib/record-store.mjs';

const live = (o = {}) => ({
  id: '41', kind: 'edge', signal_id: 'e1', basis: 'qualified', event_seq: '7', status: 'scored', reason: null,
  legs: [{ marketId: '1', won: true }], resolution_sha256: 'aa', shares: '10', cost: '5', fees: '0.1', paid: '10',
  pnl: '4.9', ret: '0.96', promised_met: true, won: null, ...o,
});
const rescore = (o = {}) => ({ status: 'scored', legs: [{ marketId: '1', won: false }], resolutionSha256: 'bb',
  shares: 10, cost: 5, fees: 0.1, paid: 0, pnl: -5.1, ret: -1, promisedMet: false, won: null, ...o });

test('exclude with live row copies numbers, excluded + reason + supersedes', () => {
  const row = toRow(buildSupersede({ live: live(), mode: 'exclude', reason: ' detector bug ' }));
  assert.equal(row.status, 'excluded');
  assert.equal(row.reason, 'detector bug');
  assert.equal(row.supersedes, 41);
  assert.equal(row.event_seq, 7);
  assert.equal(row.pnl, 4.9);
  assert.equal(row.resolution_sha256, 'aa');
  assert.deepEqual(row.legs, [{ marketId: '1', won: true }]);
  assert.equal(row.promised_met, true);
});
test('exclude with live void row keeps null money', () => {
  const row = toRow(buildSupersede({ live: live({ status: 'void', pnl: null, shares: null, cost: null, fees: null, paid: null, ret: null, promised_met: null, reason: 'not_clean_outcome' }), mode: 'exclude', reason: 'x' }));
  assert.equal(row.status, 'excluded');
  assert.equal(row.pnl, null);
  assert.equal(row.supersedes, 41);
});
test('exclude with no live row: original row, empty legs, empty hash, null money', () => {
  const row = toRow(buildSupersede({ live: null, mode: 'exclude', reason: 'bug',
    target: { kind: 'calibration', signalId: 'c1', basis: 'anchor', eventSeq: 3 } }));
  assert.deepEqual([row.kind, row.signal_id, row.basis, row.event_seq, row.supersedes], ['calibration', 'c1', 'anchor', 3, null]);
  assert.equal(row.status, 'excluded');
  assert.deepEqual(row.legs, []);
  assert.equal(row.resolution_sha256, EMPTY_LEGS_SHA256);
  for (const k of ['shares', 'cost', 'fees', 'paid', 'pnl', 'ret', 'promised_met', 'won']) assert.equal(row[k], null, k);
});
test('exclude throws: missing reason, already excluded, already superseded, bad target', () => {
  assert.throws(() => buildSupersede({ live: live(), mode: 'exclude', reason: '  ' }), /needs a reason/);
  assert.throws(() => buildSupersede({ live: null, mode: 'exclude', reason: '' , target: { kind: 'edge', signalId: 'a', basis: 'qualified', eventSeq: 1 } }), /needs a reason/);
  assert.throws(() => buildSupersede({ live: live({ status: 'excluded' }), mode: 'exclude', reason: 'x' }), /already excluded/);
  assert.throws(() => buildSupersede({ live: live({ supersededBy: 50 }), mode: 'exclude', reason: 'x' }), /already superseded/);
  assert.throws(() => buildSupersede({ live: null, mode: 'exclude', reason: 'x' }), /valid target/);
});
test('correct takes the rescore and supersedes the live row', () => {
  const row = toRow(buildSupersede({ live: live(), mode: 'correct', rescored: rescore() }));
  assert.equal(row.status, 'scored');
  assert.equal(row.pnl, -5.1);
  assert.equal(row.resolution_sha256, 'bb');
  assert.equal(row.supersedes, 41);
  assert.equal(row.reason, null);
});
test('correct to void carries the void reason', () => {
  const row = toRow(buildSupersede({ live: live(), mode: 'correct', rescored: { status: 'void', reason: 'not_clean_outcome', legs: [], resolutionSha256: 'cc' } }));
  assert.equal(row.status, 'void');
  assert.equal(row.reason, 'not_clean_outcome');
  assert.equal(row.pnl, null);
});
test('correct on an excluded live row stays excluded with its reason, numbers refreshed', () => {
  const row = toRow(buildSupersede({ live: live({ status: 'excluded', reason: 'bug' }), mode: 'correct', rescored: rescore() }));
  assert.equal(row.status, 'excluded');
  assert.equal(row.reason, 'bug');
  assert.equal(row.pnl, -5.1);
});
test('correct throws: open, same hash, no live, already superseded', () => {
  assert.throws(() => buildSupersede({ live: live(), mode: 'correct', rescored: { status: 'open' } }), /open/);
  assert.throws(() => buildSupersede({ live: live(), mode: 'correct' }), /open/);
  assert.throws(() => buildSupersede({ live: live(), mode: 'correct', rescored: rescore({ resolutionSha256: 'aa' }) }), /same resolution hash/);
  assert.throws(() => buildSupersede({ live: null, mode: 'correct', rescored: rescore() }), /needs a live row/);
  assert.throws(() => buildSupersede({ live: live({ supersededBy: 9 }), mode: 'correct', rescored: rescore() }), /already superseded/);
  assert.throws(() => buildSupersede({ live: live(), mode: 'bogus' }), /unknown mode/);
});
test('parseSupersedeArgs', () => {
  assert.deepEqual(parseSupersedeArgs(['--exclude', 'edge:a:b', '--reason', 'r']), { mode: 'exclude', kind: 'edge', signalId: 'a:b', reason: 'r', apply: false });
  assert.equal(parseSupersedeArgs(['--correct', 'calibration:z', '--apply']).apply, true);
  assert.throws(() => parseSupersedeArgs(['--exclude', 'edge:a']), /--reason/);
  assert.throws(() => parseSupersedeArgs(['--exclude', 'edge:a', '--correct', 'edge:a', '--reason', 'r']), /exactly one/);
  assert.throws(() => parseSupersedeArgs([]), /exactly one/);
  assert.throws(() => parseSupersedeArgs(['--exclude', 'nope', '--reason', 'r']), /kind:signalId|<kind>:<signalId>/);
  assert.throws(() => parseSupersedeArgs(['--correct', 'edge:a', '--reason', 'r']), /only for --exclude/);
  assert.throws(() => parseSupersedeArgs(['--correct', 'edge:a', '--bogus']), /unknown argument/);
  assert.throws(() => parseSupersedeArgs(['--exclude', '--reason', 'r']), /needs a value/);
});
