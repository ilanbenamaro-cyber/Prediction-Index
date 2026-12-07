// test/calibration-bins.test.js — aggregates, the out-of-sample live gate, versioning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateSamples, buildBins, binKey, liveBinsOf } from '../core/calibration/bins.js';
import { wilson } from '../core/calibration/stats.js';
import { CONFIG } from '../core/calibration/category.js';

const agg = (split, n, k, mean = 0.85, key = ['sports', 10, 'H2']) => ({
  category: key[0], band: key[1], horizon: key[2], split, n, k, sumPriceMicros: Math.round(mean * 1e6) * n,
});
const binOf = (r) => r.bins.find((b) => b.key === binKey('sports', 10, 'H2'));

test('216 bins always; sub-minimum is collecting with no rate', () => {
  const r = buildBins([agg('train', 199, 190), agg('test', 300, 290)]);
  assert.equal(r.bins.length, 216);
  const b = binOf(r);
  assert.equal(b.status, 'collecting');
  assert.equal(b.rate, null); assert.equal(b.lo, null); assert.equal(b.hi, null);
  assert.equal(binOf(buildBins([agg('train', 200, 190), agg('test', 199, 190)])).status, 'collecting');
  assert.equal(buildBins([]).bins.length, 216);
});

test('live when both halves show the same bias; served stats pool both halves', () => {
  const b = binOf(buildBins([agg('train', 200, 190), agg('test', 200, 190)]));
  assert.equal(b.status, 'live');
  assert.equal(b.direction, 'over');
  assert.equal(b.n, 400); assert.equal(b.k, 380);
  const w = wilson(380, 400);
  assert.equal(b.lo, w.lo); assert.equal(b.hi, w.hi);
  assert.ok(Math.abs(b.meanPrice - 0.85) < 1e-9);
  assert.deepEqual(Object.keys(liveBinsOf(buildBins([agg('train', 200, 190), agg('test', 200, 190)]).bins)), ['sports|10|H2']);
});

test('unconfirmed when the bias reverses or vanishes out of sample', () => {
  let b = binOf(buildBins([agg('train', 200, 190), agg('test', 200, 150)]));
  assert.equal(b.status, 'unconfirmed'); assert.equal(b.rate, null);
  b = binOf(buildBins([agg('train', 200, 190), agg('test', 200, 170)]));
  assert.equal(b.status, 'unconfirmed');
  assert.equal(b.n, 400); // n shown, rate not
});

test('version is order-independent and moves with data and owner knobs', () => {
  const a = [agg('train', 200, 190), agg('test', 200, 190), agg('train', 10, 2, 0.3, ['politics', 3, 'H3'])];
  const v = buildBins(a).version;
  assert.equal(buildBins([...a].reverse()).version, v);
  assert.notEqual(buildBins([agg('train', 200, 191), ...a.slice(1)]).version, v);
  const cfg = structuredClone(CONFIG); cfg.splitDate = '2025-08-01T00:00:00Z';
  assert.notEqual(buildBins(a, cfg).version, v);
  const cfg2 = structuredClone(CONFIG); cfg2.categories[1].tags.push('Litecoin');
  assert.notEqual(buildBins(a, cfg2).version, v);
  // string-typed numbers from the RPC give the same version
  assert.equal(buildBins(a.map((x) => ({ ...x, n: String(x.n), k: String(x.k), sumPriceMicros: String(x.sumPriceMicros) }))).version, v);
});

test('aggregateSamples sums integer micros per bin and split', () => {
  const s = (price, outcome, split = 'train') => ({ category: 'crypto', band: 4, horizon: 'H1', split, price, outcome });
  const out = aggregateSamples([s(0.41, 1), s(0.43, 0), s(0.455555, 1), s(0.4, 1, 'test')]);
  const tr = out.find((a) => a.split === 'train');
  assert.deepEqual(tr, { category: 'crypto', band: 4, horizon: 'H1', split: 'train', n: 3, k: 2, sumPriceMicros: 410000 + 430000 + 455555 });
  assert.equal(out.length, 2);
});
