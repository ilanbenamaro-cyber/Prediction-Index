// test/calibration-price-gap.test.js — PR 1.11 stopgap for DQ P0-3 (still the rule for v1 bins rows; calibration v2's
// ½-band-width guard: test/calibration-v2.test.js): a bin's rate is applied only to book levels
// whose implied YES price sits within maxGapFromBinMean of the bin's mean sample price. One predicate
// (nearBinMean) in three places: walkSide / detectCalibration, the findCandidates prefilter, verify's checkSignal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectCalibration, walkSide, nearBinMean } from '../core/calibration/signal.js';
import { findCandidates } from '../core/calibration/candidates.js';
import { aggregateSamples, buildBins, binsVersionOf } from '../core/calibration/bins.js';
import { ownerKnobs, ratingConfigOf } from '../core/calibration/category.js';
import { checkSignal, checkBinsVersion } from '../lib/verify-calibration-checks.mjs';
import { feeFnFromSchedule } from '../lib/ingest/fees.mjs';
import CONFIG_V1 from '../core/calibration/config-v1.json' with { type: 'json' };

const NOW = Date.parse('2026-12-01T12:00:00Z');
const END = new Date(NOW + 7 * 86_400_000).toISOString(); // H2
// prod calibration_bins 2667562c3b0b6606, crypto|0|H2 (stored stats; NO side only: direction 'under')
const CRYPTO = {
  n: 1785,
  k: 5,
  rate: 0.0028011204481792717,
  lo: 0.0011970288087848066,
  hi: 0.006540716109490796,
  meanPrice: 0.010983473389355743,
  direction: 'under',
};
const KEY = 'crypto|0|H2';
const LIVE = { [KEY]: CRYPTO };
const info = { feesEnabled: false };
const feeFn = feeFnFromSchedule(info);
const cand = {
  marketId: 'eth900',
  eventId: 'e',
  question: 'Will Ethereum dip to $900 in December?',
  endDate: END,
  category: 'crypto',
  volume: 50_000,
  outcomes: '["Yes", "No"]',
  yesToken: 'y',
  noToken: 'n',
  fee: 0,
};
const book = (levels) => ({ asks: levels.map(([p, s]) => ({ price: String(p), size: String(s) })).reverse() });
const detect = (noLevels) =>
  detectCalibration(cand, new Map([['n', book(noLevels)]]), { liveBins: LIVE, binsVersion: 'bv', now: NOW, feeFnOf: () => feeFn, feeInfoOf: () => info }, V1);
// the rating config of a v1 bins row (v1 bands + the 1¢ guard)
const V1 = ratingConfigOf(null);
const binsOf = () => ({ bins: new Map([[KEY, { key: KEY, status: 'live', ...CRYPTO }]]) });

test('config: maxGapFromBinMean is the 1¢ owner knob and is hashed into the bins version', () => {
  assert.equal(CONFIG_V1.maxGapFromBinMean, 0.01);
  assert.equal(ownerKnobs(CONFIG_V1).maxGapFromBinMean, 0.01);
  const aggs = aggregateSamples([{ category: 'crypto', band: 0, horizon: 'H2', split: 'train', outcome: 0, price: 0.01 }]);
  assert.notEqual(buildBins(aggs, { ...CONFIG_V1, maxGapFromBinMean: 0.02 }).version, buildBins(aggs).version);
  assert.equal(binsVersionOf(aggs, ownerKnobs(CONFIG_V1)), buildBins(aggs).version);
});

test('nearBinMean: within the gap inclusive, outside excluded, no mean -> false, missing knob throws', () => {
  assert.equal(nearBinMean(0.020983, CRYPTO, V1), true); // 0.999998¢ above the mean
  assert.equal(nearBinMean(CRYPTO.meanPrice + 0.01, CRYPTO, V1), true); // exactly 1¢ (float-tolerant)
  assert.equal(nearBinMean(0.022, CRYPTO, V1), false);
  assert.equal(nearBinMean(0.047, CRYPTO, V1), false);
  assert.equal(nearBinMean(0.002, CRYPTO, V1), true); // below the mean, within 1¢
  assert.equal(nearBinMean(0.01, { ...CRYPTO, meanPrice: null }, V1), false);
  assert.throws(() => nearBinMean(0.01, CRYPTO, { ...V1, maxGapFromBinMean: undefined }), /maxGapFromBinMean/);
});

test('crypto|0|H2: a NO ask implying YES 4.7¢ yields no signal (DQ P0-3 "Ethereum dip to $900")', () => {
  // NO ask .953 -> implied YES .047: in band 0, NO agrees with the 'under' bin, and 1 − hi − .953 = +4.0¢ at the
  // bound — every pre-PR-1.11 condition holds; only the price gap (4.7¢ vs mean 1.1¢) stops it.
  assert.ok(1 - CRYPTO.hi - 0.953 > 0);
  assert.deepEqual(detect([[0.953, 15_331]]), []);
  assert.equal(walkSide({ ladder: [{ price: 0.953, size: 15_331 }], side: 'NO', band: 0, bin: CRYPTO, feeFn, cfg: V1 }), null);
  // the same ask under a wide gap would have signalled: the guard is what removes it
  const wide = { ...V1, maxGapFromBinMean: 1 };
  assert.equal(
    detectCalibration(
      cand,
      new Map([['n', book([[0.953, 100]])]]),
      { liveBins: LIVE, binsVersion: 'bv', now: NOW, feeFnOf: () => feeFn, feeInfoOf: () => info },
      wide,
    ).length,
    1,
  );
});

test('crypto|0|H2: a NO ask within 1¢ of the mean still signals; a best ask past the gap blocks the whole side', () => {
  // NO asks ascending: .98 (implied YES 2.0¢, gap .9¢), .985 (1.5¢), .99 (1.0¢) — all inside the bound 1 − hi
  const [s, ...rest] = detect([
    [0.98, 50],
    [0.985, 100],
    [0.99, 70],
  ]);
  assert.equal(rest.length, 0);
  assert.equal(s.side, 'NO');
  assert.equal(s.band, 0);
  assert.equal(s.binKey, KEY);
  assert.equal(s.shares, 220);
  assert.deepEqual(checkSignal(s, { binsOfVersion: binsOf(), rowId: s.id }).failures, []);
  // the walk stops at the FIRST level past the gap: a 4.7¢ best ask blocks even though deeper levels are near the mean
  assert.deepEqual(
    detect([
      [0.953, 10],
      [0.985, 100],
    ]),
    [],
  );
});

test('walkSide stops at the first level more than the gap from the mean even while the bound still holds', () => {
  // a YES 'over' bin whose bound sits 5¢ above its mean: the gap, not the bound, ends the walk
  const bin = { n: 500, k: 150, rate: 0.3, lo: 0.3, hi: 0.34, meanPrice: 0.25, direction: 'over' };
  const ladder = [
    { price: 0.25, size: 10 },
    { price: 0.258, size: 10 },
    { price: 0.265, size: 10 },
    { price: 0.27, size: 10 },
  ];
  const w = walkSide({ ladder, side: 'YES', band: 3, bin, feeFn: () => 0, cfg: V1 });
  assert.deepEqual(
    w.levels.map((l) => l.price),
    [0.25, 0.258],
  );
  assert.ok(bin.lo - 0.265 > 0, 'the third level passes the bound: only the gap stops it');
});

test('the three call sites agree: walkSide, findCandidates prefilter and checkSignal use one predicate', () => {
  const opts = { now: NOW, feeFnOfMarket: () => feeFn, feeIndexOf: () => 0 };
  const mkt = (bid) => ({
    id: `m${bid}`,
    question: 'Q',
    endDate: END,
    outcomes: '["Yes", "No"]',
    volumeNum: 50_000,
    clobTokenIds: ['y', 'n'],
    bestAsk: 0.99,
    bestBid: bid,
    feesEnabled: false,
  });
  for (const impliedYes of [0.008, 0.015, 0.0209, 0.022, 0.03, 0.047]) {
    // all inside the NO bound 1 − hi
    const expected = nearBinMean(impliedYes, CRYPTO, V1);
    const noAsk = Math.round((1 - impliedYes) * 1e6) / 1e6;
    // 1. detection / walkSide
    assert.equal(detect([[noAsk, 100]]).length === 1, expected, `detect at implied ${impliedYes}`);
    // 2. prefilter (the YES bid is the NO side's implied YES)
    const r = findCandidates([{ id: 'e', tags: ['Crypto'], markets: [mkt(impliedYes)] }], LIVE, opts, V1);
    assert.equal(r.candidates.length === 1, expected, `prefilter at implied ${impliedYes}`);
    // 3. the gate: a stored signal at this level (forged past the guard) is flagged exactly when the guard rejects it
    const forged = detectCalibration(
      cand,
      new Map([['n', book([[noAsk, 100]])]]),
      { liveBins: LIVE, binsVersion: 'bv', now: NOW, feeFnOf: () => feeFn, feeInfoOf: () => info },
      { ...V1, maxGapFromBinMean: 1 },
    )[0];
    const flagged = checkSignal(forged, { binsOfVersion: binsOf(), rowId: forged.id }).failures.some((f) => /price-gap guard/.test(f));
    assert.equal(flagged, !expected, `gate at implied ${impliedYes}`);
  }
});

test('checkBinsVersion: stored bins built before a signal-only knob changed pass with a loud KNOB DRIFT note', () => {
  const aggs = aggregateSamples([{ category: 'crypto', band: 0, horizon: 'H2', split: 'train', outcome: 0, price: 0.01 }]);
  const { maxGapFromBinMean, ...oldKnobs } = ownerKnobs(CONFIG_V1); // the knobs stored before PR 1.11
  assert.equal(maxGapFromBinMean, 0.01);
  const oldVersion = binsVersionOf(aggs, oldKnobs);
  const { bins } = buildBins(aggs);
  const latest = { version: oldVersion, config: oldKnobs, bins: new Map(bins.map((b) => [b.key, b])) };
  const r = checkBinsVersion({ latest, aggs });
  assert.deepEqual(r.failures, []);
  assert.ok(
    r.notes.some((n) => /KNOB DRIFT/.test(n) && /maxGapFromBinMean/.test(n) && n.includes(buildBins(aggs).version)),
    r.notes.join('\n'),
  );
  // a bin-building knob drift still fails
  const minNDrift = { ...oldKnobs, minN: 100 };
  assert.equal(checkBinsVersion({ latest: { ...latest, version: binsVersionOf(aggs, minNDrift), config: minNDrift }, aggs }).failures.length, 1);
  // a stored version that does not reproduce under its own knobs fails
  assert.equal(checkBinsVersion({ latest: { ...latest, version: 'deadbeefdeadbeef' }, aggs }).failures.length, 1);
  // no stored config: cannot prove anything -> fails as before
  assert.equal(checkBinsVersion({ latest: { ...latest, config: null }, aggs }).failures.length, 1);
});
