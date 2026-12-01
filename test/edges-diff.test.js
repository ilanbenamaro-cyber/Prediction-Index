import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffEdges } from '../lib/edges-diff.mjs';

const e = (id, shares = 100, netPerShare = 0.13) => ({ id, shares, netPerShare });
const m = (...es) => new Map(es.map((x) => [x.id, x]));

test('new id -> opened', () => {
  const d = diffEdges(m(), m(e('a')));
  assert.deepEqual(d.opened.map((x) => x.id), ['a']);
  assert.equal(d.resized.length + d.closed.length, 0);
});
test('gone id -> closed (carries the previous edge)', () => {
  const d = diffEdges(m(e('a', 100)), m());
  assert.deepEqual(d.closed.map((x) => x.id), ['a']);
  assert.equal(d.closed[0].shares, 100);
  assert.equal(d.opened.length + d.resized.length, 0);
});
test('size 100 -> 80 not resized; 100 -> 74 resized', () => {
  assert.equal(diffEdges(m(e('a', 100)), m(e('a', 80))).resized.length, 0);
  const d = diffEdges(m(e('a', 100)), m(e('a', 74)));
  assert.deepEqual(d.resized.map((x) => x.id), ['a']);
  assert.equal(d.resized[0].shares, 74);
});
test('net/share 0.130 -> 0.134 not resized; -> 0.136 resized', () => {
  assert.equal(diffEdges(m(e('a', 100, 0.13)), m(e('a', 100, 0.134))).resized.length, 0);
  assert.equal(diffEdges(m(e('a', 100, 0.13)), m(e('a', 100, 0.136))).resized.length, 1);
});
test('unchanged edge emits nothing', () => {
  const d = diffEdges(m(e('a')), m(e('a')));
  assert.deepEqual(d, { opened: [], resized: [], closed: [] });
});
