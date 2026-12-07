import test from 'node:test';
import assert from 'node:assert/strict';
import { qualifyingEvent, legState, scoreSignal, awaitingResolution } from '../core/record/score.js';

const counted = { tradable: true, net: 5 };
const untradable = { tradable: false, net: 5 };

const mk = (id, prices, extra = {}) => ({
  id, closed: true, umaResolutionStatus: 'resolved', resolutionStatus: null,
  outcomes: '["Yes","No"]', outcomePrices: prices, closedTime: '2026-12-07 08:19:58.126857+00', ...extra,
});
const mapOf = (...ms) => new Map(ms.map((m) => [String(m.id), m]));
const leg = (marketId, side) => ({ marketId, token: `t${marketId}`, side, question: 'q' });

test('qualifyingEvent picks first counted by seq order given', () => {
  const evs = [
    { seq: 5, kind: 'opened', payload: untradable },
    { seq: 9, kind: 'resized', payload: counted },
    { seq: 12, kind: 'opened', payload: counted },
  ];
  assert.equal(qualifyingEvent(evs).seq, 9);
});
test('qualifyingEvent two counted opened -> first', () => {
  const evs = [{ seq: 3, kind: 'opened', payload: counted }, { seq: 4, kind: 'opened', payload: counted }];
  assert.equal(qualifyingEvent(evs).seq, 3);
});
test('qualifyingEvent ignores closed events', () => {
  assert.equal(qualifyingEvent([{ seq: 1, kind: 'closed', payload: counted }, { seq: 2, kind: 'opened', payload: counted }]).seq, 2);
  assert.equal(qualifyingEvent([{ seq: 1, kind: 'closed', payload: counted }]), null);
});
test('qualifyingEvent none counted -> null', () => {
  assert.equal(qualifyingEvent([{ seq: 1, kind: 'opened', payload: untradable }]), null);
  assert.equal(qualifyingEvent([]), null);
});

test('legState uma resolved 1/0 -> final won1 1', () => {
  const s = legState(mk('1', '["1","0"]'));
  assert.equal(s.state, 'final'); assert.equal(s.won1, 1);
  assert.equal(s.record.outcomePrices, '["1","0"]');
  assert.equal(s.record.marketId, '1');
});
test('legState resolutionStatus resolved, uma null, 0/1 -> final won1 0', () => {
  const s = legState(mk('1', '["0","1"]', { umaResolutionStatus: null, resolutionStatus: 'resolved' }));
  assert.equal(s.state, 'final'); assert.equal(s.won1, 0);
});
test('legState arrays instead of strings', () => {
  const s = legState(mk('1', ['1', '0'], { outcomes: ['Yes', 'No'] }));
  assert.equal(s.state, 'final'); assert.equal(s.won1, 1);
  assert.deepEqual(s.record.outcomePrices, ['1', '0']);
});
test('legState settled 50/50 -> void', () => {
  assert.equal(legState(mk('1', '["0.5","0.5"]')).state, 'void');
});
test('legState open cases', () => {
  assert.equal(legState(mk('1', '["1","0"]', { umaResolutionStatus: null })).state, 'open');
  assert.equal(legState(mk('1', '["1","0"]', { closed: false })).state, 'open');
  const u = legState(undefined);
  assert.equal(u.state, 'open'); assert.equal(u.record, null);
});
test('legState missing fields -> null in record', () => {
  const s = legState({ id: 7, closed: true, umaResolutionStatus: 'resolved', outcomePrices: '["1","0"]' });
  assert.equal(s.record.closedTime, null); assert.equal(s.record.outcomes, null); assert.equal(s.record.marketId, '7');
});

const edge = (legs, payout, extra = {}) => ({ legs, payout, shares: 100, perShareCost: 0.97, gross: 3, net: 2.6, ...extra });

test('edge threshold: low 1, high 0 -> both legs won', () => {
  const p = edge([leg('1', 'YES'), leg('2', 'NO')], 1);
  const r = scoreSignal('edge', p, mapOf(mk('1', '["1","0"]'), mk('2', '["0","1"]')));
  assert.equal(r.status, 'scored');
  assert.equal(r.shares, 100); assert.equal(r.cost, 97); assert.equal(r.fees, 0.4);
  assert.equal(r.paid, 200); assert.equal(r.pnl, 102.6);
  assert.equal(r.ret, Math.round((102.6 / 97.4) * 1e6) / 1e6);
  assert.equal(r.promisedMet, true); assert.equal(r.won, null);
  assert.equal(r.legs[0].won, true); assert.equal(r.legs[1].won, true);
  assert.match(r.resolutionSha256, /^[0-9a-f]{64}$/);
});
test('edge threshold: both 1 -> one won', () => {
  const p = edge([leg('1', 'YES'), leg('2', 'NO')], 1);
  const r = scoreSignal('edge', p, mapOf(mk('1', '["1","0"]'), mk('2', '["1","0"]')));
  assert.equal(r.paid, 100); assert.equal(r.pnl, 2.6); assert.equal(r.promisedMet, true);
});
test('edge deadline pair paying 2', () => {
  const p = edge([leg('1', 'NO'), leg('2', 'YES')], 2);
  const r = scoreSignal('edge', p, mapOf(mk('1', '["0","1"]'), mk('2', '["1","0"]')));
  assert.equal(r.paid, 200); assert.equal(r.promisedMet, true);
});
test('edge exclusive 3 NO legs all won', () => {
  const p = edge([leg('1', 'NO'), leg('2', 'NO'), leg('3', 'NO')], 2);
  const r = scoreSignal('edge', p, mapOf(mk('1', '["0","1"]'), mk('2', '["0","1"]'), mk('3', '["0","1"]')));
  assert.equal(r.paid, 300); assert.equal(r.promisedMet, true);
});
test('edge exclusive two NO lose -> promised not met', () => {
  const p = edge([leg('1', 'NO'), leg('2', 'NO'), leg('3', 'NO')], 2);
  const r = scoreSignal('edge', p, mapOf(mk('1', '["1","0"]'), mk('2', '["1","0"]'), mk('3', '["0","1"]')));
  assert.equal(r.paid, 100); assert.equal(r.promisedMet, false);
});
test('calibration NO side outcome 0 -> won', () => {
  const p = { marketId: '1', token: 't', side: 'NO', shares: 50, perShareCost: 0.6, perShareFee: 0.01 };
  const r = scoreSignal('calibration', p, mapOf(mk('1', '["0","1"]')));
  assert.equal(r.status, 'scored'); assert.equal(r.won, true); assert.equal(r.paid, 50);
  assert.equal(r.cost, 30); assert.equal(r.fees, 0.5); assert.equal(r.pnl, 19.5);
  assert.equal(r.promisedMet, null); assert.equal(r.legs.length, 1);
});
test('calibration YES side outcome 0 -> lost', () => {
  const p = { marketId: '1', token: 't', side: 'YES', shares: 50, perShareCost: 0.6, perShareFee: 0 };
  const r = scoreSignal('calibration', p, mapOf(mk('1', '["0","1"]')));
  assert.equal(r.won, false); assert.equal(r.paid, 0);
});
test('one leg open + one void -> open', () => {
  const p = edge([leg('1', 'YES'), leg('2', 'NO')], 1);
  const r = scoreSignal('edge', p, mapOf(mk('1', '["0.5","0.5"]'), mk('2', '["1","0"]', { closed: false })));
  assert.deepEqual(r, { status: 'open' });
});
test('missing market -> open', () => {
  assert.equal(scoreSignal('edge', edge([leg('1', 'YES')], 1), new Map()).status, 'open');
});
test('settled with unclean leg -> void with hash', () => {
  const p = edge([leg('1', 'YES'), leg('2', 'NO')], 1);
  const r = scoreSignal('edge', p, mapOf(mk('1', '["0.5","0.5"]'), mk('2', '["1","0"]')));
  assert.equal(r.status, 'void'); assert.equal(r.reason, 'not_clean_outcome');
  assert.equal(r.legs.length, 2); assert.match(r.resolutionSha256, /^[0-9a-f]{64}$/);
});
test('hash deterministic and sensitive', () => {
  const p = edge([leg('1', 'YES'), leg('2', 'NO')], 1);
  const a = scoreSignal('edge', p, mapOf(mk('1', '["1","0"]'), mk('2', '["0","1"]')));
  const b = scoreSignal('edge', p, mapOf(mk('1', '["1","0"]'), mk('2', '["0","1"]')));
  const c = scoreSignal('edge', p, mapOf(mk('1', '["1","0"]'), mk('2', '["0","1"]', { outcomePrices: '["0.0","1"]' })));
  assert.equal(a.resolutionSha256, b.resolutionSha256);
  assert.notEqual(a.resolutionSha256, c.resolutionSha256);
});

const NOW = Date.parse('2026-12-20T00:00:00Z');
test('awaitingResolution 8 days true, 6 days false', () => {
  const m = (t) => ({ closed: true, umaResolutionStatus: null, resolutionStatus: null, closedTime: t });
  assert.equal(awaitingResolution([m('2026-12-12 00:00:00+00')], NOW), true);
  assert.equal(awaitingResolution([m('2026-12-14 00:00:00+00')], NOW), false);
  assert.equal(awaitingResolution([{ ...m('2026-12-01 00:00:00+00'), umaResolutionStatus: 'resolved' }], NOW), false);
  assert.equal(awaitingResolution([undefined], NOW), false);
});
