// test/survival-router.test.js — PR 1.8 (methodology 1.17.0): the survival router only accepts real P(>X) curves,
// generic ladders read absolute dollars, and a ladder that still can't be priced is a typed 422.
// Every board here is a LIVE gamma event + CLOB book captured 2026-12-18 (test/fixtures/router-live-2026-12.json,
// gotcha 12); synthetic questions are marked DERIVED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  marketShapeFromEvent,
  marketShapeFromMarkets,
  survivalLadder,
  dateOnlyLadder,
  hasConjunction,
  survivalUnitFromMarkets,
  fetchMarketMeta,
  parseClobTokenIds,
} from '../core/fetch.js';
import { computeMarketRecord, survivalBootstrap } from '../lib/compute.mjs';
import { assertSurvivalLadder, applyTailMassRule, buildSnapshotRecord } from '../core/snapshot.js';
import { defaultConfigForLadder, loadMarketConfig, labelGt } from '../core/market-config.js';
import { tailMass, TAIL_MASS_MAX } from '../core/tail-mass.js';
import { buildCategoricalRecord } from '../core/categorical.js';
import { validateRecord } from '../core/validate.js';
import { impliedMedianLabel, unitFromLadder, tailMeanNote } from '../lib/format-detail.mjs';
import { thresholdTemplate, dateMask } from '../core/edges/structure.js';
import * as templates from '../core/text/templates.js';

const FX = JSON.parse(readFileSync(new URL('./fixtures/router-live-2026-12.json', import.meta.url), 'utf8'));
const NOW = Date.parse(FX.capturedAt);
const INK = 'ink-fdv-above-one-day-after-launch';
const BTC = 'when-will-bitcoin-hit-150k';
const JENSEN = 'jensen-huang-resigned-or-removed-and-nvidia-market-cap-above-4t-end-of-2026';
const SATOSHI = 'will-satoshi-move-any-bitcoin-in-2026';
const H200 = 'h200-average-rental-price-in-december-2026';
const qs = (slug) => FX.events[slug].markets.map((m) => m.question);

/** Stub global fetch with the captured gamma event + CLOB books of one slug (hermetic; no network). */
async function withNet(slug, fn) {
  const { mid, book, last } = FX.clob[slug];
  const orig = globalThis.fetch;
  const warn = console.warn;
  console.warn = () => {};
  globalThis.fetch = async (url) => {
    const u = String(url);
    let body;
    if (u.startsWith('https://gamma-api.polymarket.com/events')) body = [FX.events[slug]];
    else if (u.endsWith('/midpoints')) body = mid;
    else if (u.endsWith('/prices')) body = book;
    else if (u.includes('/last-trade-price')) body = last[new URL(u).searchParams.get('token_id')] ?? { price: null };
    else throw new Error(`unexpected fetch ${u}`);
    return { ok: true, status: 200, statusText: 'OK', json: async () => body };
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
    console.warn = warn;
  }
}

// ── routing on live boards ────────────────────────────────────────────────────────────────────

test('live routes: real $ curves stay survival; date-only / conjunction / repeated / range / mixed boards leave it', () => {
  const want = {
    [INK]: 'survival', // FDV "$100M … $3B": distinct absolute thresholds, one template
    [H200]: 'survival', // ordinary "$5.00 … $8.00" ladder: unchanged
    [BTC]: 'categorical', // 9 legs all "$150k", differ only by date, proof fails → raw categorical
    [JENSEN]: 'unsupported', // "resignation or removal … and Nvidia's market cap above/below $4T"
    'opensea-fdv-above-one-day-after-launch': 'unsupported', // two "$100M" legs
    'aapl-week-december-18-2026': 'unsupported', // "$315-$320" range legs (two $ tokens)
    'what-will-claude-opus-output-token-price-hit-in-2026': 'unsupported', // "at or above" and "at or below" legs
    [SATOSHI]: 'categorical', // non-$ date legs, proof fails (unchanged route)
    'will-noble-launch-a-token-by': 'deadline_cdf', // proven ladder (unchanged route)
  };
  for (const [slug, shape] of Object.entries(want)) {
    assert.equal(marketShapeFromEvent(FX.events[slug], null, NOW).shape, shape, slug);
  }
});

test('survivalLadder: one $ token, one template, distinct absolute thresholds, no conjunction', () => {
  assert.equal(survivalLadder(qs(INK)), true);
  assert.equal(survivalLadder(qs(H200)), true);
  assert.equal(survivalLadder(qs(BTC)), false); // one repeated threshold
  assert.equal(survivalLadder(qs(JENSEN)), false);
  assert.equal(survivalLadder(['Will X be above $1B?', 'Will X be above $1,000M?']), false); // DERIVED: same absolute value
  assert.equal(survivalLadder(['Will X be above $900 B?', 'Will X be above $1 T?']), false); // DERIVED: spaced suffix (D29)
  assert.equal(survivalLadder(['Will X be at or above $70 in 2026?', 'Will X be at or above $60 in 2026?']), true); // comparator, not a conjunction
});

test('hasConjunction: joins of two conditions only; comparator idioms are not conjunctions', () => {
  for (const q of qs(JENSEN)) assert.equal(hasConjunction(q), true, q);
  assert.equal(hasConjunction('Will the price be at or above $70 in 2026?'), false);
  assert.equal(hasConjunction('Will BTC close at $100,000 or less on Dec 31?'), false);
  assert.equal(hasConjunction('Will X be $1.5T or greater at close?'), false);
  assert.equal(hasConjunction('Will the Democrats sweep the House and Senate and US gas hit $4.50?'), true);
});

test('dateOnlyLadder: legs identical except their dates', () => {
  assert.equal(dateOnlyLadder(qs(BTC)), true);
  assert.equal(dateOnlyLadder(qs(INK)), false);
  assert.equal(dateOnlyLadder(qs(SATOSHI)), false); // "in 2026" vs "by …": wording differs too
  assert.equal(dateOnlyLadder(['Will X hit $1 by June 30?', 'Will X hit $1 by June 30?']), false); // DERIVED: no date differs
  assert.equal(marketShapeFromMarkets(FX.events[BTC].markets), 'categorical');
});

test('templates moved to core/text/templates.js and re-exported unchanged by core/edges/structure.js', () => {
  assert.equal(thresholdTemplate, templates.thresholdTemplate);
  assert.equal(dateMask, templates.dateMask);
  assert.equal(thresholdTemplate('Ink FDV above $1B one day after launch?'), 'ink fdv above § one day after launch?');
  assert.equal(thresholdTemplate('Will SPX close at $6,000-$6,500?'), null);
  assert.equal(dateMask('Will Bitcoin hit $150k by June 30, 2027?'), 'will bitcoin hit $150k by §?');
});

// ── money parsing (generic ladders) ───────────────────────────────────────────────────────────

test('generic ladder reads absolute dollars: Ink "$100M … $3B" → B-unit mantissas in absolute order', async () => {
  assert.deepEqual(survivalUnitFromMarkets(FX.events[INK].markets), { unit: 'B', divisor: 1e9 });
  const legs = await withNet(INK, () => fetchMarketMeta(survivalBootstrap(INK)));
  assert.deepEqual(
    legs.map((l) => l.threshold),
    [0.1, 0.25, 0.5, 1, 2, 3],
  );
  assert.deepEqual(
    legs.map((l) => l.label),
    ['>$0.1B', '>$0.25B', '>$0.5B', '>$1B', '>$2B', '>$3B'],
  );
});

test('pinned SpaceX keeps its own parse_pattern (D2); every other slug gets the money parser', () => {
  const sx = survivalBootstrap('spacex-ipo-closing-market-cap-above');
  assert.equal(sx.threshold.parser, undefined);
  assert.equal(typeof sx.threshold.parse_pattern, 'string');
  assert.equal(survivalBootstrap(INK).threshold.parser, 'money');
});

test('Ink end to end: survival record, ~99% below the lowest rung → no mean, reliability LOW, median as a $B bound', async () => {
  const { record } = await withNet(INK, () => computeMarketRecord({ id: INK, prior: null }));
  validateRecord(record);
  const d = record.snapshot.derived;
  assert.deepEqual(
    d.markets.map((m) => m.threshold),
    [0.1, 0.25, 0.5, 1, 2, 3],
  );
  assert.ok(tailMass(d.markets).below > TAIL_MASS_MAX);
  assert.equal(d.implied_mean, null);
  assert.deepEqual(d.mean, { central: null, low: null, high: null });
  assert.equal(d.confidence.reliability.tier, 'low');
  assert.ok(d.confidence.reliability.reasons.includes('tail_mass_unbounded'));
  assert.doesNotMatch(d.narrative, /Confidence is high/);
  assert.equal(tailMeanNote(d.markets, d.implied_mean, unitFromLadder(d.markets)), "can't estimate a mean: 99% of the market's probability is below $0.1B");
  const unit = unitFromLadder(d.markets);
  assert.equal(unit, 'B');
  const label = impliedMedianLabel(d.markets, d.implied_median ?? null, unit);
  assert.match(label, /\$\d+(?:\.\d+)?B$/);
  assert.notEqual(label, '< $1');
  assert.equal(label, '< $0.1B'); // the live book puts ~99% below $100M
  assert.deepEqual(
    record.snapshot.raw_inputs.map((r) => r.threshold),
    [0.1, 0.25, 0.5, 1, 2, 3],
  );
});

test('H200 (ordinary ladder) under the money parser: same thresholds and median; mean under 1.21.0 spread weights', async () => {
  const { record } = await withNet(H200, () => computeMarketRecord({ id: H200, prior: null }));
  const d = record.snapshot.derived;
  assert.deepEqual(
    d.markets.map((m) => m.threshold),
    [5, 5.25, 5.5, 5.75, 6, 6.25, 6.5, 6.75, 7, 7.25, 7.5, 7.75, 8],
  );
  assert.ok(Math.abs(d.implied_median - 5.510677466863034) < 1e-12);
  // 1.21.0 (PR 4.7): a generic ladder pools by 1 / max(spread, 1 tick); the H200 fixture's one inversion now pools
  // toward the tighter quote, moving the mean 5.54614607792933 -> 5.546645833333333 (median unchanged).
  assert.ok(Math.abs(d.implied_mean - 5.546645833333333) < 1e-12);
});

test('BTC $150k: not survival — a raw categorical (no median, no mean, never de-vigged)', async () => {
  const { record } = await withNet(BTC, () => computeMarketRecord({ id: BTC, prior: null }));
  validateRecord(record);
  const d = record.snapshot.derived;
  assert.equal(d.kind, 'categorical');
  assert.ok(d.exclusivity, 'guarded (raw) board');
  assert.notEqual(d.exclusivity.verdict, 'exclusive');
  assert.equal(d.implied_mean, undefined);
  assert.equal(d.dominant_prob, undefined);
});

test('Jensen conjunction board: typed 422 UNSUPPORTED_SHAPE, no record', async () => {
  await assert.rejects(
    withNet(JENSEN, () => computeMarketRecord({ id: JENSEN, prior: null })),
    (e) => {
      assert.equal(e.code, 422);
      assert.match(e.message, /^UNSUPPORTED_SHAPE: /);
      return true;
    },
  );
});

// ── builder guard + tail floor ───────────────────────────────────────────────────────────────

test('assertSurvivalLadder: repeated thresholds or a negative mean → 422; a sane ladder passes through', () => {
  const rec = (thresholds, mean) => ({ asset: { id: 'x' }, snapshot: { derived: { markets: thresholds.map((t) => ({ threshold: t })), implied_mean: mean } } });
  assert.throws(
    () => assertSurvivalLadder(rec([1, 1, 2], 1)),
    (e) => e.code === 422 && /not strictly increasing/.test(e.message),
  );
  assert.throws(
    () => assertSurvivalLadder(rec([1, 2, 3], -0.5)),
    (e) => e.code === 422 && /implied mean is negative/.test(e.message),
  );
  const ok = rec([1, 2, 3], 1.5);
  assert.equal(assertSurvivalLadder(ok), ok);
  assert.doesNotThrow(() => assertSurvivalLadder(rec([1, 2], null)));
});

test('tail-mass rule: generic ladders only; tails <= 20% keep their mean; the pinned SpaceX record is untouched', () => {
  const mk = (probs) => ({
    snapshot: {
      derived: {
        markets: probs.map((p, i) => ({ threshold: i + 1, adjusted_prob: p })),
        implied_mean: 2,
        mean: { central: 2, low: 1, high: 3 },
        confidence: { reliability: { tier: 'high', score: 0.9, reasons: ['full threshold set, monotonic, tight spreads'] } },
      },
    },
  });
  const generic = { threshold: { parser: 'money' } };
  const wide = applyTailMassRule(mk([0.5, 0.3, 0.1]), generic).snapshot.derived; // 50% below the lowest rung
  assert.equal(wide.implied_mean, null);
  assert.deepEqual(wide.confidence.reliability.reasons, ['tail_mass_unbounded']);
  assert.equal(applyTailMassRule(mk([0.5, 0.3, 0.1]), { threshold: { parse_pattern: 'x' } }).snapshot.derived.implied_mean, 2); // pinned: never
  assert.equal(applyTailMassRule(mk([0.9, 0.5, 0.25]), generic).snapshot.derived.implied_mean, null); // 25% above the top
  const ok = applyTailMassRule(mk([0.85, 0.5, 0.15]), generic).snapshot.derived;
  assert.equal(ok.implied_mean, 2);
  assert.equal(ok.confidence.reliability.tier, 'high');
  // SpaceX (pinned, parity-frozen): the rule is a no-op, and its tails are tiny anyway
  const fx = JSON.parse(readFileSync(new URL('./fixtures/spacex-reference-latest.json', import.meta.url), 'utf8'));
  const CFG = loadMarketConfig('spacex');
  const live = {
    fetched_at: fx.snapshot.fetched_at,
    endpoints: fx.snapshot.source.endpoints,
    raw_inputs: fx.snapshot.raw_inputs,
    raw_sha256: fx.snapshot.source.raw_sha256,
    markets: fx.snapshot.raw_inputs.map((r) => ({ label: labelGt(CFG, r.threshold), threshold: r.threshold, prob: parseFloat(r.midpoint), volume: r.volume })),
  };
  const rec = buildSnapshotRecord(live, fx.methodology_version, { stale: false, closedCount: 0, liquidityDrop: null }, CFG, null);
  const before = JSON.stringify(rec.snapshot.derived);
  applyTailMassRule(rec, CFG);
  assert.equal(JSON.stringify(rec.snapshot.derived), before);
  assert.equal(CFG.threshold.parser, undefined);
  const t = tailMass(rec.snapshot.derived.markets);
  assert.ok(t.below <= TAIL_MASS_MAX && t.above <= TAIL_MASS_MAX);
});

test('an unproven all-$ date ladder is never de-vigged, even with an in-band sum', () => {
  const live = {
    fetched_at: '2026-12-18T00:00:00.000Z',
    endpoints: [],
    raw_sha256: 'x',
    raw_inputs: [],
    total_volume: 0,
    outcomes: [
      // DERIVED: in-band sum, no "by" wording → assessExclusivity alone would call it exclusive
      { label: 'June', prob: 0.5, volume: 1, question: 'Will gas hit $5 in June?' },
      { label: 'July', prob: 0.45, volume: 1, question: 'Will gas hit $5 in July?' },
    ],
  };
  const cfg = { id: 'g', name: 'g', platform: 'p', market_url: null, resolves: null };
  assert.equal(buildCategoricalRecord(live, '1.17.0', cfg).snapshot.derived.exclusivity, undefined);
  const raw = buildCategoricalRecord({ ...live, unproven_date_ladder: true }, '1.17.0', cfg).snapshot.derived;
  assert.equal(raw.exclusivity.verdict, 'ambiguous');
  assert.equal(raw.dominant_prob, undefined);
  assert.equal(parseClobTokenIds({ clobTokenIds: '[]' }), null); // (sanity: helper import used by withNet)
});
