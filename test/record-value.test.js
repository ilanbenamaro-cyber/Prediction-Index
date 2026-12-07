import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DUST_USD, valueUsdOf, isCounted } from '../core/record/value.js';

test('DUST_USD is 1', () => assert.equal(DUST_USD, 1));
test('valueUsdOf: edge uses net, calibration uses evPerShare*shares', () => {
  assert.equal(valueUsdOf({ net: 2.5 }), 2.5);
  assert.equal(valueUsdOf({ kind: 'calibration', evPerShare: 0.02, shares: 100 }), 2);
});
test('isCounted: tradable and >= $1', () => {
  assert.equal(isCounted({ tradable: true, net: 1 }), true);
  assert.equal(isCounted({ tradable: true, net: 0.99 }), false);
  assert.equal(isCounted({ tradable: false, net: 5 }), false);
});
