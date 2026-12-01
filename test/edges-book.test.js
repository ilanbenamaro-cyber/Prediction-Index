import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAsks, walkBasket } from '../core/edges/book.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);
const zero = () => 0;

test('empty asks -> null', () => {
  assert.equal(normalizeAsks({ asks: [] }), null);
  assert.equal(normalizeAsks({}), null);
  assert.equal(normalizeAsks(null), null);
});

test('asks with price 1.0 and 0 only -> null', () => {
  assert.equal(normalizeAsks({ asks: [{ price: '1.0', size: '5' }, { price: '0', size: '5' }] }), null);
});

test('invalid levels dropped, never repaired', () => {
  const r = normalizeAsks({ asks: [{ price: 'x', size: '5' }, { price: '0.3', size: '0' }, { price: '0.4', size: '7' }] });
  assert.deepEqual(r, [{ price: 0.4, size: 7 }]);
});

test('unsorted (CLOB descending) asks -> sorted ascending, strings parsed', () => {
  const r = normalizeAsks({ asks: [{ price: '0.45', size: '120.5' }, { price: '0.30', size: '10' }, { price: 0.38, size: 4 }] });
  assert.deepEqual(r, [{ price: 0.3, size: 10 }, { price: 0.38, size: 4 }, { price: 0.45, size: 120.5 }]);
});

test('two-leg pair, payout 1, zero fee', () => {
  const w = walkBasket([[{ price: 0.4, size: 100 }, { price: 0.45, size: 50 }], [{ price: 0.55, size: 80 }]], 1, [zero, zero]);
  assert.equal(w.shares, 80);
  near(w.perShareCost, 0.95);
  near(w.gross, 4);
  near(w.net, 4);
});

test('fees can remove the edge but first step is still taken', () => {
  const f = () => 0.03;
  const w = walkBasket([[{ price: 0.4, size: 100 }, { price: 0.45, size: 50 }], [{ price: 0.55, size: 80 }]], 1, [f, f]);
  assert.equal(w.shares, 80);
  near(w.gross, 4);
  near(w.fees, 4.8);
  near(w.net, -0.8);
});

test('NO basket of 3 legs, payout 2', () => {
  const l = [{ price: 0.6, size: 10 }];
  const w = walkBasket([l, l, l], 2, [zero, zero, zero]);
  assert.equal(w.shares, 10);
  near(w.cost, 18);
  near(w.perShareCost, 1.8);
  near(w.gross, 2);
});

test('a null ladder -> null; no first-step edge -> null', () => {
  assert.equal(walkBasket([[{ price: 0.4, size: 1 }], null], 1, [zero, zero]), null);
  assert.equal(walkBasket([[{ price: 0.5, size: 1 }], [{ price: 0.5, size: 1 }]], 1, [zero, zero]), null);
});

test('maxLevels caps steps', () => {
  const a = Array.from({ length: 5 }, (_, i) => ({ price: 0.1 + i * 0.01, size: 1 }));
  const w = walkBasket([a, [{ price: 0.5, size: 100 }]], 1, [zero, zero], 2);
  assert.equal(w.shares, 2);
});
