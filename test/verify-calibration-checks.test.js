// test/verify-calibration-checks.test.js — pure checks behind scripts/gates/verify-calibration.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBinsVersion, checkAggregates, checkCounts, checkCategories, checkUniverseCal, checkSignal, checkCalAnchors, summaryLine,
} from '../lib/verify-calibration-checks.mjs';
import { aggregateSamples, buildBins } from '../core/calibration/bins.js';
import { detectCalibration } from '../core/calibration/signal.js';
import { feeFnFromSchedule } from '../lib/ingest/fees.mjs';
import { ratingConfigOf } from '../core/calibration/category.js';

const sample = (i, extra = {}) => ({ marketId: `m${i}`, category: 'sports', band: 10, horizon: 'H2', split: i % 2 ? 'test' : 'train', price: 0.9, outcome: 1, ...extra });

test('bins version: stored == rebuild passes; a different version fails', () => {
  const aggs = aggregateSamples([sample(1), sample(2)]);
  const { version, bins } = buildBins(aggs);
  assert.deepEqual(checkBinsVersion({ latest: { version, bins: new Map(bins.map((b) => [b.key, b])) }, aggs }).failures, []);
  assert.equal(checkBinsVersion({ latest: { version: 'other', bins: [] }, aggs }).failures.length, 1);
  assert.equal(checkBinsVersion({ latest: null, aggs }).failures.length, 1);
});

test('aggregates must match exactly; counts must agree', () => {
  const samples = [sample(1), sample(2)];
  const rpc = aggregateSamples(samples).map((a) => ({ ...a, n: String(a.n) }));
  assert.deepEqual(checkAggregates(rpc, samples).failures, []);
  assert.equal(checkAggregates(rpc, [sample(1)]).failures.length > 0, true);
  assert.deepEqual(checkCounts({ exact: 5, paged: 5, stored: 5 }).failures, []);
  assert.equal(checkCounts({ exact: 5, paged: 4, stored: 3 }).failures.length, 2);
});

test('categories: mapping drift, orphan samples and mismatches fail', () => {
  const ledger = [{ market_id: 'm1', tags: ['NBA'], category: 'sports' }, { market_id: 'm2', tags: ['Politics'], category: 'sports' }];
  const r = checkCategories(ledger, [sample(1), sample(2), sample(3)]);
  assert.equal(r.failures.length, 2); // drift (m2), orphan (m3)
  assert.deepEqual(checkCategories([{ market_id: 'm1', tags: ['NBA'], category: 'sports' }], [sample(1)]).failures, []);
});

test('universe cal must match the live keys of its stored bins version', () => {
  const bins = { bins: new Map([['a', { key: 'a', status: 'live' }], ['b', { key: 'b', status: 'collecting' }]]) };
  assert.deepEqual(checkUniverseCal({ binsVersion: 'v', liveBins: { a: {} }, candidates: [] }, bins).failures, []);
  assert.equal(checkUniverseCal({ binsVersion: 'v', liveBins: { a: {}, b: {} } }, bins).failures.length, 1);
  assert.equal(checkUniverseCal({ binsVersion: 'v', liveBins: {} }, null).failures.length, 1);
  assert.deepEqual(checkUniverseCal(null, null).failures, []);
});

const NOW = Date.parse('2026-12-01T12:00:00Z');
const BIN = { n: 500, k: 475, rate: 0.95, lo: 0.93, hi: 0.966, meanPrice: 0.91, direction: 'over' };
const info = { feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } };
function realSignal() {
  const cand = { marketId: 'm1', eventId: 'e1', question: 'Q', endDate: new Date(NOW + 7 * 86_400_000).toISOString(), category: 'sports', volume: 50_000, outcomes: '["Yes", "No"]', yesToken: 'y', noToken: 'n', fee: 0 };
  const books = new Map([['y', { asks: [{ price: '0.92', size: '50' }, { price: '0.9', size: '100' }] }]]);
  const [s] = detectCalibration(cand, books, { liveBins: { 'sports|10|H2': BIN }, binsVersion: 'bv', now: NOW, feeFnOf: () => feeFnFromSchedule(info), feeInfoOf: () => info }, ratingConfigOf(null)); // v1 bins
  return s;
}
const binsOf = (status = 'live') => ({ bins: new Map([['sports|10|H2', { key: 'sports|10|H2', status, ...BIN }]]) });

test('signal replays from its own books + bin + feeInfo', () => {
  const s = realSignal();
  assert.deepEqual(checkSignal(s, { binsOfVersion: binsOf(), rowId: s.id }).failures, []);
  assert.ok(checkSignal({ ...s, evPerShare: s.evPerShare + 0.01, netPerShare: s.evPerShare + 0.01 }, { binsOfVersion: binsOf() }).failures.some((f) => /replay evPerShare/.test(f)));
  assert.ok(checkSignal({ ...s, booksSha256: '0'.repeat(64) }, { binsOfVersion: binsOf() }).failures.some((f) => /booksSha256/.test(f)));
  assert.ok(checkSignal(s, { binsOfVersion: binsOf('unconfirmed') }).failures.some((f) => /not live/.test(f)));
  assert.ok(checkSignal({ ...s, feeInfo: null }, { binsOfVersion: binsOf() }).failures.some((f) => /known fee/.test(f)));
  assert.ok(checkSignal({ ...s, tradable: false }, { binsOfVersion: binsOf() }).failures.length > 0);
  // direction guard (a): a side opposite the stored bin's direction fails the gate
  assert.ok(checkSignal({ ...s, side: s.side === 'YES' ? 'NO' : 'YES' }, { binsOfVersion: binsOf() }).failures.some((f) => /direction/.test(f)));
});

test('anchors: earliest opened seq with a bins_version', () => {
  const ev = [{ signal_id: 'a', kind: 'opened', seq: 3 }, { signal_id: 'a', kind: 'opened', seq: 9 }, { signal_id: 'b', kind: 'opened', seq: 4 }];
  assert.deepEqual(checkCalAnchors(ev, [{ signal_id: 'a', opened_seq: 3, bins_version: 'v' }, { signal_id: 'b', opened_seq: 4, bins_version: 'v' }]).failures, []);
  assert.equal(checkCalAnchors(ev, [{ signal_id: 'a', opened_seq: 9, bins_version: 'v' }]).failures.length, 2);
  assert.equal(summaryLine({ failures: [], signals: 1, samples: 2, version: 'v' }), 'PASS (1 signals, 2 samples, bins vv)');
});

import { crosscheckEvent } from '../lib/verify-calibration-checks.mjs';
import { outcomeOf, isYesNoExact } from '../core/calibration/sample.js';

test('crosscheck: Yes/No counts agree, disagree, or are not comparable', () => {
  const g = (op) => ({ outcomes: '["Yes", "No"]', outcomePrices: op });
  const ro = [{ threshold: 1, outcome: 'Yes' }, { threshold: 2, outcome: 'No' }];
  assert.equal(crosscheckEvent(ro, [g('["1", "0"]'), g('["0", "1"]')], outcomeOf, isYesNoExact).status, 'agree');
  assert.equal(crosscheckEvent(ro, [g('["1", "0"]'), g('["1", "0"]')], outcomeOf, isYesNoExact).status, 'disagree');
  assert.equal(crosscheckEvent(ro, [g('["1", "0"]')], outcomeOf, isYesNoExact).status, 'not_comparable');
  assert.equal(crosscheckEvent(null, [g('["1", "0"]')], outcomeOf, isYesNoExact).status, 'not_comparable');
});
