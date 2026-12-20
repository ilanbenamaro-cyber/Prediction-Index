// PR 3.6 (CQ P2-9): the display decisions moved out of TSX into format modules — detail cards (lib/detail-format.mjs),
// the Opportunities value / stability tones and untradable line (lib/opportunities-format.mjs) and the edge page's
// net colour (lib/edge-format.mjs). TSX maps what these return.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvedBand, settledRangeLabel, analyticsCards, velocityCard, dispersionCard } from '../lib/detail-format.mjs';
import { valueTone, stabilityTone, untradableLine } from '../lib/opportunities-format.mjs';
import { netClass } from '../lib/edge-format.mjs';

const leg = (threshold, outcome) => ({ threshold, outcome });

test('resolvedBand / settledRangeLabel', () => {
  const step = [leg(1, 'Yes'), leg(2, 'Yes'), leg(3, 'No')];
  assert.equal(resolvedBand(step, 'T'), 'settled in $2–3T  (>$2T Yes · >$3T No)');
  assert.equal(resolvedBand(step, '%'), 'settled in 2–3%  (>2% Yes · >3% No)');
  assert.equal(resolvedBand([leg(3, 'Yes'), leg(2, 'No')], 'T'), 'settled (see per-threshold outcomes for the exact settlement pattern)');
  assert.equal(resolvedBand([leg(5, 'Yes')], 'B'), 'settled above $5B');
  assert.equal(resolvedBand([leg(5, 'No')], 'B'), 'settled below $5B');
  assert.equal(resolvedBand([], 'B'), null);
  assert.equal(resolvedBand(undefined, 'B'), null);
  assert.equal(settledRangeLabel(step, 'T'), 'Settled: $2–3T range');
  assert.equal(settledRangeLabel([leg(5, 'Yes')], ''), 'Settled above $5');
  assert.equal(settledRangeLabel(null, ''), 'settled');
});

test('analyticsCards: four cards and the synthesis line; null without analytics', () => {
  assert.equal(analyticsCards(null, 'T'), null);
  const a = analyticsCards(
    {
      shape: { skew_bowley: 0.2, entropy: 0.4, fat_tail: 1.5, dominant_bucket: { label: '$2–3T' } },
      dispersion: { trend: 'converging', iqr_width: 0.25 },
      velocity: { acceleration: 'accelerating', drift_30d_annualized: -0.12 },
    },
    'T',
  );
  assert.deepEqual(
    a.cards.map((c) => [c.v, c.s]),
    [
      ['right (upside) (0.20)', 'Bowley skew → right-skewed (1.50×)'],
      ['tight (0.40)', 'lo = market agrees · mass $2–3T'],
      ['converging · width $0.25T', 'narrowing → growing certainty'],
      ['accelerating', 'median drift −$0.12T/yr (30d)'],
    ],
  );
  assert.equal(a.synthesis, 'tight consensus; right-skewed; mass centred on $2–3T; band narrowing');
  const empty = analyticsCards({}, '%');
  assert.deepEqual(
    empty.cards.map((c) => c.v),
    ['—', '—', 'collecting', 'collecting'],
  );
  assert.equal(empty.synthesis, '');
});

test('velocityCard / dispersionCard', () => {
  assert.deepEqual(velocityCard({ status: 'collecting', days_have: 3 }, 'T'), { value: 'Collecting', sub: '3/7 days · populates at 7' });
  assert.deepEqual(velocityCard({ status: 'ok', kind: 'binary', trend: 'rising', change: 0.034, period: '7d' }, ''), {
    value: 'rising',
    sub: 'fitted trend · +3.4pp over 7d',
  });
  assert.deepEqual(velocityCard({ status: 'ok', kind: 'threshold_ladder', trend: 'falling', change: -0.1, period: '7d' }, 'T'), {
    value: 'falling',
    sub: 'fitted trend · −$0.10T over 7d',
  });
  assert.deepEqual(
    velocityCard(
      { status: 'ok', kind: 'binary', jump: { hasRecentJump: true, jumpMagnitude: 0.12, jumpDate: '2026-12-01', postJumpStdDev: 0.01, stable: true } },
      '',
    ),
    { value: 'converged', sub: 'jumped +12.0pp on 2026-12-01 · stable since (σ=1.0pp)' },
  );
  assert.deepEqual(velocityCard({ status: 'weird' }, ''), { value: '—', sub: '' });
  assert.deepEqual(dispersionCard({ status: 'not_applicable' }, ''), { value: 'n/a', sub: 'no settlement distribution' });
  assert.deepEqual(dispersionCard({ status: 'collecting', days_have: 9 }, ''), { value: 'Collecting', sub: '9/30 days · populates at 30' });
  assert.deepEqual(dispersionCard({ status: 'ok', direction: 'converging', change_pct: -0.12, current_width: 0.3 }, 'T'), {
    value: 'converging',
    sub: 'IQR −12% · width $0.30T (30d)',
  });
});

test('Opportunities tones: kind colour only while not missing; stability and untradable are neutral states (R3)', () => {
  assert.equal(valueTone({ kind: 'guaranteed' }), 'tone-g');
  assert.equal(valueTone({ kind: 'statistical' }), 'tone-s');
  assert.equal(valueTone({ kind: 'guaranteed', missing: true }), '');
  assert.equal(stabilityTone({ stability: { label: 'steady' } }), 'steady');
  assert.equal(stabilityTone({ stability: { label: 'flickering' } }), 'flickering');
  assert.equal(stabilityTone({ missing: true, stability: { label: 'steady' } }), 'missing');
  assert.deepEqual(untradableLine({ missing: true }), { icon: 'missing', text: 'missing at last scan: not tradable now' });
  assert.deepEqual(untradableLine({ missing: true }, true), { icon: 'missing', text: 'Missing at last scan: not tradable now.' });
  assert.deepEqual(untradableLine({ stale: true }), { icon: 'stale', text: 'stale quote: not tradable now' });
  assert.deepEqual(untradableLine({ reason: 'fee_unknown' }, true), { icon: 'untradable', text: 'Untradable: fee_unknown.' });
  for (const it of [{ stability: { label: 'steady' } }, { stability: { label: 'flickering' } }]) assert.doesNotMatch(stabilityTone(it), /tone-/);
});

test('edge page net colour: the guaranteed green only for a positive net on a live edge; red for a loss', () => {
  assert.equal(netClass(1, { feesUnknown: false, live: true }), 'tone-g');
  assert.equal(netClass(1, { feesUnknown: false, live: false }), '');
  assert.equal(netClass(-1, { feesUnknown: false, live: true }), 'tone-r');
  assert.equal(netClass(0, { feesUnknown: false, live: true }), 'tone-r');
  assert.equal(netClass(1, { feesUnknown: true, live: true }), '');
});
