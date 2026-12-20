// test/helpers/shape-records.mjs — one market record per detail-view shape (binary, survival, bucket, guarded bucket,
// touch, categorical, deadline_cdf), shared by the detail-view render smoke tests (PR 3.6) and the UI gallery's
// fixture generator (scripts/dev/gallery-fixtures.mjs, PR 5.0). Records come from the captured live fixtures in
// test/fixtures (computed through lib/compute.mjs with a stubbed fetch); binary and touch have no live fixture, so they
// are built by core's own builders from small inputs.
import { loadFixture, computeFromFixture } from './fixture-records.mjs';
import { buildBinaryRecord } from '../../core/binary.js';
import { buildTouchRecord } from '../../core/touch-record.js';

const ROUTER = loadFixture('router-live-2026-12');
const BUCKET = loadFixture('bucket-guard-live-2026-12');
const ONE_SIDED = loadFixture('one-sided-live-2026-12');

export function binaryRecord() {
  const live = {
    fetched_at: '2026-12-17T14:47:00Z',
    endpoints: ['g'],
    raw_inputs: [
      { token_id: 'y', threshold: 1, midpoint: '0.004', best_bid: '0.003', best_ask: '0.005', volume: 125000 },
      { token_id: 'n', threshold: 0, midpoint: '0.996', best_bid: '0.995', best_ask: '0.997', volume: 125000 },
    ],
    raw_sha256: 'a'.repeat(64),
    probability: 0.004,
    probability_no: 0.996,
    total_volume: 250000,
    yes_best_bid: 0.003,
    yes_best_ask: 0.005,
    midpoint_fallback: null,
    liquidity: null,
    title: 'Will X happen before 2027?',
    end_date: '2026-12-31T23:59:00Z',
  };
  const config = {
    id: 'bin',
    name: 'Will X happen before 2027?',
    title: 'Will X happen before 2027?',
    kind: 'binary',
    platform: 'polymarket',
    market_url: 'https://polymarket.com/event/bin',
    resolves: '2026-12-31',
  };
  return buildBinaryRecord(live, '1.0.0', config, { state: 'OPEN' });
}

export function touchRecord() {
  const live = {
    fetched_at: '2026-12-17T14:47:00Z',
    endpoints: [],
    raw_inputs: [],
    raw_sha256: 'b'.repeat(64),
    high_series: [
      { level: 80, prob: 0.9 },
      { level: 90, prob: 0.4 },
      { level: 100, prob: 0.1 },
    ],
    low_series: [
      { level: 60, prob: 0.1 },
      { level: 70, prob: 0.6 },
    ],
    implied_range: { low: 68, high: 92, confidence: 0.5 },
    unit: '',
    total_volume: 1_234_567,
  };
  const config = {
    id: 'wti',
    name: 'WTI hit',
    title: 'What will WTI crude oil hit in January 2027?',
    platform: 'polymarket',
    market_url: 'https://polymarket.com/event/wti',
    resolves: '2027-01-31',
  };
  return buildTouchRecord(live, '1.7.1', config, { state: 'OPEN' });
}

/**
 * [name, make (returns a promise of the record), expected derived.kind].
 * @type {[string, () => Promise<any>, string | undefined][]}
 */
export const SHAPE_CASES = [
  ['binary', async () => binaryRecord(), 'binary'],
  ['survival', () => computeFromFixture(ROUTER, 'ink-fdv-above-one-day-after-launch'), undefined],
  ['bucket', () => computeFromFixture(BUCKET, 'amazons-market-cap-end-of-2026'), undefined],
  ['bucket (guarded, raw only)', () => computeFromFixture(BUCKET, 'jensen-huang-net-worth-on-december-31-2026'), undefined],
  ['touch', async () => touchRecord(), 'directional_touch'],
  ['categorical', () => computeFromFixture(ONE_SIDED, 'how-many-fed-rate-cuts-in-2026'), 'categorical'],
  ['deadline_cdf', () => computeFromFixture(ROUTER, 'will-noble-launch-a-token-by'), 'deadline_cdf'],
];
