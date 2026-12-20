// test/deadline-cdf-record.test.js — the deadline_cdf record builder + schema branch (Task 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeadlineCdfRecord } from '../core/deadline-cdf.js';
import { hashRawInputs } from '../core/fetch.js';
import { validateRecord } from '../core/validate.js';
import { SCHEMA_VERSION } from '../core/snapshot.js';
import methodology from '../core/methodology.json' with { type: 'json' };
import published from './fixtures/v1-archive-methodology.json' with { type: 'json' };

const CONFIG = { id: 'x-by', name: 'X by ...?', platform: 'polymarket', market_url: 'u', resolves: '2027-12-31' };
const QS = ['March 31, 2027', 'June 30, 2027', 'September 30, 2027', 'December 31, 2027'];

function liveFixture({ probs = [0.08, 0.21, 0.38, 0.55], settled = [null, null, null, null], extraOutcomes = [] } = {}) {
  const raw_inputs = probs.map((p, i) => ({
    token_id: `t${i}`, threshold: i, midpoint: String(p), best_bid: String(p - 0.01), best_ask: String(p + 0.01),
    volume: 100 + i, midpoint_source: 'clob_midpoint',
  }));
  return {
    fetched_at: '2026-12-17T12:00:00.000Z',
    endpoints: ['gamma', 'midpoints', 'prices'],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    outcomes: [
      ...probs.map((p, i) => ({
        label: QS[i], prob: p, volume: 100 + i, midpoint_source: 'clob_midpoint',
        best_bid: String(p - 0.01), best_ask: String(p + 0.01),
        question: `Will X happen by ${QS[i]}?`, leg_end_date: `${QS[i].slice(-4)}-${['04-01', '07-01', '10-01', '12-31'][i]}T04:00:00Z`.replace('12-31T04', '12-31T04'),
        market_id: `m${i}`, settled: settled[i],
      })),
      ...extraOutcomes,
    ],
    total_volume: 406,
    title: 'X by ...?',
    end_date: '2027-12-31',
    status: [],
    midpoint_fallback: { lastTradeCount: 0, skippedCount: 0 },
  };
}
const proofFor = (n = 4, extra = {}) => ({
  rules_form: 'by', proven_at: '2026-12-17T12:00:00.000Z',
  curve_legs: Array.from({ length: n }, (_, i) => ({ id: `m${i}`, deadline: ['2027-03-31', '2027-06-30', '2027-09-30', '2027-12-31'][i], created: { lo: 1e12 + i, hi: 1e12 + i } })),
  not_comparable: [], ...extra,
});
const build = (live, proof = proofFor()) => buildDeadlineCdfRecord(live, '1.15.0', CONFIG, { state: 'OPEN' }, proof);

test('record passes validateRecord and carries the current schema (2.7.0: asset.title, PR 5.4) / deadline_cdf since methodology 1.15.0', () => {
  const rec = build(liveFixture());
  assert.doesNotThrow(() => validateRecord(rec));
  assert.equal(rec.schema_version, SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, '2.7.0');
  const dl = methodology.changelog.find((c) => c.version === '1.15.0');
  assert.ok(dl, 'methodology changelog keeps the 1.15.0 entry');
  assert.match(dl.change, /deadline_cdf/);
  // The frozen v1 archive copy (test/fixtures, = docs/api/v1/methodology.json) was published at 1.15.0;
  // it is an archive, no longer kept in sync with core/methodology.json.
  assert.equal(published.version, '1.15.0');
  assert.deepEqual(published.changelog[0], dl);
  const d = rec.snapshot.derived;
  assert.equal(d.kind, 'deadline_cdf');
  assert.equal(d.windows.length, 5);
  assert.equal(d.legs[0].deadline, '2027-03-31');
  assert.equal(d.legs[0].raw_probability, 0.08);
  assert.equal(typeof d.legs[0].adjusted_probability, 'number');
  assert.equal('settled' in d.legs[0], false);
  const { not_comparable: _nc, ...proofFields } = proofFor();
  assert.deepEqual(d.timing.basis, { ...proofFields, legs_priced: 4, legs_total: 4 }); // not_comparable lives once, in derived
  assert.equal(d.assumptions_version, undefined);
  assert.equal(rec.assumptions_version, null);
});

test('raw_inputs and raw_sha256 come from live untouched (D2)', () => {
  const live = liveFixture();
  const rec = build(live);
  assert.deepEqual(rec.snapshot.raw_inputs, live.raw_inputs);
  assert.equal(rec.snapshot.source.raw_sha256, live.raw_sha256);
  assert.equal(rec.snapshot.source.raw_sha256, hashRawInputs(rec.snapshot.raw_inputs));
});

test('windows summing 0.98 fail validation', () => {
  const rec = build(liveFixture());
  rec.snapshot.derived.windows[0].probability -= 0.02;
  assert.throws(() => validateRecord(rec), /windows sum/);
});

test('a falling adjusted curve fails validation', () => {
  const rec = build(liveFixture());
  rec.snapshot.derived.legs[2].adjusted_probability = 0.01;
  assert.throws(() => validateRecord(rec), /adjusted/);
});

test('narrative: median window and beyond_last wording', () => {
  assert.equal(build(liveFixture()).snapshot.derived.narrative, 'Markets put the median between Sep 30, 2027 and Dec 31, 2027.');
  const low = build(liveFixture({ probs: [0.05, 0.1, 0.15, 0.2] })).snapshot.derived;
  assert.deepEqual(low.median, { beyond_last: true });
  assert.equal(low.narrative, 'Markets price less than 50% by Dec 31, 2027.');
});

test('not_comparable: absent when empty, present with labels when the proof lists them', () => {
  assert.equal('not_comparable' in build(liveFixture()).snapshot.derived, false);
  const extra = [{ label: 'Odd leg', prob: 0.3, volume: 5, question: 'Will X happen in 2027?', market_id: 'z9', settled: null }];
  const rec = build(liveFixture({ extraOutcomes: extra }), proofFor(4, { not_comparable: [{ id: 'z9', reason: 'created_apart' }] }));
  assert.deepEqual(rec.snapshot.derived.not_comparable, [{ id: 'z9', label: 'Odd leg', reason: 'created_apart' }]);
  assert.equal('not_comparable' in rec.snapshot.derived.timing.basis, false);
  assert.doesNotThrow(() => validateRecord(rec));
});

test('a leg whose date cannot be read or disagrees with endDate is left out and listed', () => {
  const live = liveFixture();
  live.outcomes[1].leg_end_date = '2030-01-01T00:00:00Z';
  live.outcomes[3].question = 'Will X happen soon?';
  const d = build(live).snapshot.derived;
  assert.deepEqual(d.legs.map((l) => l.id), ['m0', 'm2']);
  assert.deepEqual(d.not_comparable.map((n) => [n.id, n.reason]), [['m1', 'end_date_mismatch'], ['m3', 'unparsed']]);
});

test('fewer than 2 priced legs: raw legs, no windows, still valid', () => {
  const live = liveFixture();
  live.outcomes[0].prob = NaN; live.outcomes[1].prob = NaN; live.outcomes[2].prob = NaN;
  const rec = build(live);
  const d = rec.snapshot.derived;
  assert.equal('windows' in d, false);
  assert.equal(d.timing.basis.legs_priced, 1);
  assert.equal(d.timing.basis.legs_total, 4);
  assert.equal(d.legs[0].raw_probability, null);
  assert.doesNotThrow(() => validateRecord(rec));
});

test('a settled-yes leg: happened, no windows', () => {
  const d = build(liveFixture({ settled: [null, 'yes', null, null] })).snapshot.derived;
  assert.deepEqual(d.happened, { by: '2027-06-30' });
  assert.equal('windows' in d, false);
  assert.equal(d.legs[1].settled, 'yes');
  assert.equal(d.narrative, 'Happened by Jun 30, 2027.');
});

test('F4: schema requires every stored curve leg to carry a {lo, hi} creation range (null rejected)', () => {
  const rec = build(liveFixture(), proofFor(4));
  assert.doesNotThrow(() => validateRecord(rec));
  const bad = JSON.parse(JSON.stringify(rec));
  bad.snapshot.derived.timing.basis.curve_legs[0].created = null;
  assert.throws(() => validateRecord(bad));
  const missing = JSON.parse(JSON.stringify(rec));
  delete missing.snapshot.derived.timing.basis.curve_legs[1].created.hi;
  assert.throws(() => validateRecord(missing));
});
