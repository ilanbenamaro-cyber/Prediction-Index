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

const multi = () => [
  [{ price: 0.4, size: 100 }, { price: 0.45, size: 50 }],
  [{ price: 0.5, size: 30 }, { price: 0.52, size: 100 }],
];

test('multi-step walk across partially consumed level: levelsUsed trace and booksTouched exact', () => {
  const w = walkBasket(multi(), 1, [zero, zero]);
  assert.equal(w.shares, 130);
  assert.deepEqual(w.levelsUsed, [
    [{ price: 0.4, size: 30 }, { price: 0.4, size: 70 }, { price: 0.45, size: 30 }],
    [{ price: 0.5, size: 30 }, { price: 0.52, size: 70 }, { price: 0.52, size: 30 }],
  ]);
  assert.deepEqual(w.booksTouched, multi());
});

test('booksTouched keeps full book sizes and only the consumed prefix', () => {
  const w = walkBasket([[{ price: 0.4, size: 100 }, { price: 0.45, size: 50 }, { price: 0.9, size: 5 }], [{ price: 0.55, size: 80 }]], 1, [zero, zero]);
  assert.equal(w.shares, 80);
  assert.deepEqual(w.booksTouched, [[{ price: 0.4, size: 100 }], [{ price: 0.55, size: 80 }]]);
});

test('replay on booksTouched reproduces the walk', () => {
  const f = () => 0.001;
  const cases = [
    [multi(), 1, [zero, zero]],
    [multi(), 1, [f, f]],
    [[[{ price: 0.4, size: 100 }, { price: 0.45, size: 50 }], [{ price: 0.55, size: 80 }]], 1, [zero, zero]],
  ];
  for (const [l, p, fe] of cases) {
    const w = walkBasket(l, p, fe);
    assert.ok(w);
    assert.deepEqual(walkBasket(w.booksTouched, p, fe, w.maxLevels), w);
  }
});

test('maxLevels recorded in walk', () => {
  assert.equal(walkBasket(multi(), 1, [zero, zero]).maxLevels, 10);
  assert.equal(walkBasket(multi(), 1, [zero, zero], 2).maxLevels, 2);
});

test('0.45 + 0.55 at payout 1 is not taken', () => {
  assert.equal(walkBasket([[{ price: 0.45, size: 5 }], [{ price: 0.55, size: 5 }]], 1, [zero, zero]), null);
  const w = walkBasket([[{ price: 0.4, size: 5 }, { price: 0.45, size: 5 }], [{ price: 0.55, size: 10 }]], 1, [zero, zero]);
  assert.equal(w.shares, 5);
});

test('feeOfs length mismatch throws TypeError', () => {
  assert.throws(() => walkBasket(multi(), 1, [zero]), TypeError);
});
