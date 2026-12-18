import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffEdges } from '../lib/edges-diff.mjs';

const e = (id, shares = 100, netPerShare = 0.13) => ({ id, shares, netPerShare });
const m = (...es) => new Map(es.map((x) => [x.id, x]));
const pm = (...es) => new Map(es.map((x) => [x.id, { edge: x, logged: x }]));

test('new id -> opened', () => {
  const d = diffEdges(pm(), m(e('a')));
  assert.deepEqual(d.opened.map((x) => x.id), ['a']);
  assert.equal(d.resized.length + d.closed.length, 0);
});
test('gone id -> closed (carries the previous edge)', () => {
  const d = diffEdges(pm(e('a', 100)), m());
  assert.deepEqual(d.closed.map((x) => x.id), ['a']);
  assert.equal(d.closed[0].shares, 100);
  assert.equal(d.opened.length + d.resized.length, 0);
});
test('size 100 -> 80 not resized; 100 -> 74 resized', () => {
  assert.equal(diffEdges(pm(e('a', 100)), m(e('a', 80))).resized.length, 0);
  const d = diffEdges(pm(e('a', 100)), m(e('a', 74)));
  assert.deepEqual(d.resized.map((x) => x.id), ['a']);
  assert.equal(d.resized[0].shares, 74);
});
test('net/share 0.130 -> 0.134 not resized; -> 0.136 resized', () => {
  assert.equal(diffEdges(pm(e('a', 100, 0.13)), m(e('a', 100, 0.134))).resized.length, 0);
  assert.equal(diffEdges(pm(e('a', 100, 0.13)), m(e('a', 100, 0.136))).resized.length, 1);
});
test('unchanged edge emits nothing', () => {
  const d = diffEdges(pm(e('a')), m(e('a')));
  assert.deepEqual(d, { opened: [], resized: [], closed: [], absent: new Map(), returned: new Set(), cooled: [] });
});
test('drift: logged 100, scans 90/81/73 -> resized only at 73', () => {
  const prev = new Map([['a', { edge: e('a', 100), logged: e('a', 100) }]]);
  assert.equal(diffEdges(prev, m(e('a', 90))).resized.length, 0);
  assert.equal(diffEdges(prev, m(e('a', 81))).resized.length, 0);
  assert.equal(diffEdges(prev, m(e('a', 73))).resized.length, 1);
});
test('baseline is logged, not latest scan', () => {
  const prev = new Map([['a', { edge: e('a', 81), logged: e('a', 100) }]]);
  assert.equal(diffEdges(prev, m(e('a', 73))).resized.length, 1);
  assert.equal(diffEdges(prev, m(e('a', 81))).resized.length, 0);
});

test('tradable false -> true with same size is resized', () => {
  const p = { id: 'a', shares: 100, netPerShare: 0.13, tradable: false, net: 13 };
  const n = { ...p, tradable: true };
  assert.equal(diffEdges(new Map([['a', { edge: p, logged: p }]]), new Map([['a', n]])).resized.length, 1);
});
test('net crossing $1 is resized even under the size/net-per-share thresholds; counted->counted small move is not', () => {
  const mk = (net) => ({ id: 'a', shares: 100, netPerShare: 0.01, tradable: true, net });
  const run = (a, b) => diffEdges(new Map([['a', { edge: a, logged: a }]]), new Map([['a', b]])).resized.length;
  assert.equal(run(mk(0.9), mk(1.1)), 1);
  assert.equal(run(mk(1.1), mk(1.2)), 0);
});
test('calibration signal crossing $1 via evPerShare*shares is resized', () => {
  const mk = (ev) => ({ id: 'c', kind: 'calibration', shares: 100, netPerShare: ev, evPerShare: ev, tradable: true });
  const run = (a, b) => diffEdges(new Map([['c', { edge: a, logged: a }]]), new Map([['c', b]])).resized.length;
  assert.equal(run(mk(0.0099), mk(0.0101)), 1);
});

// F3 / controller ruling R10: only a move INTO counted (vs the logged baseline) forces an event
const ed = (tradable, net, extra = {}) => ({ id: 'a', shares: 100, netPerShare: 0.01, tradable, net, ...extra });
const runR = (logged, next) => diffEdges(new Map([['a', { edge: logged, logged }]]), new Map([['a', next]])).resized.length;
test('R10: into counted via tradable flip (value >= $1) -> resized', () => {
  assert.equal(runR(ed(false, 5), ed(true, 5)), 1);
});
test('R10: into counted via $1 crossing -> resized', () => {
  assert.equal(runR(ed(true, 0.5), ed(true, 1.5)), 1);
});
test('R10: counted -> uncounted with small moves is NOT resized', () => {
  assert.equal(runR(ed(true, 5), ed(false, 5)), 0); // tradable flip out
  assert.equal(runR(ed(true, 1.2), ed(true, 0.9)), 0); // $1 crossing down
});
test('R10: untradable -> tradable but value < $1 with small moves is NOT resized', () => {
  assert.equal(runR(ed(false, 0.5), ed(true, 0.5)), 0);
});
test('R10: flicker after a logged counted baseline emits no further events', () => {
  const logged = ed(true, 5);
  const prev = new Map([['a', { edge: logged, logged }]]);
  for (const n of [ed(false, 5), ed(true, 5), ed(false, 5), ed(true, 0.9), ed(true, 5)]) {
    assert.equal(diffEdges(prev, new Map([['a', n]])).resized.length, 0);
  }
});
test('R10: old thresholds still apply on the way out of counted', () => {
  assert.equal(runR(ed(true, 5), ed(false, 5, { shares: 70 })), 1);
});
