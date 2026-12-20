// test/bucket-guard.test.js — PR 1.9 (methodology 1.18.0, schema 2.3.0): the bucket mass guard.
// Live boards captured 2026-12-18 (test/fixtures/bucket-guard-live-2026-12.json; gotcha 12): OpenAI IPO and Oura
// (tick-floor buckets beside a ~99% "No IPO" leg), Perplexity (a real conditional PMF), Jensen net worth (bucket
// prices summing far above 1), Amazon (an ordinary board), Nvidia (an ordinary board with min-tick tails).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { assessBucketMass, weightlessReason, CONDITION_FLOOR, MIN_TICK } from '../core/bucket-guard.js';
import { EXCLUSIVE_SUM_MIN, EXCLUSIVE_SUM_MAX } from '../core/bands.js';
import { computeMarketRecord } from '../lib/compute.mjs';
import { validateRecord } from '../core/validate.js';
import { SCHEMA_VERSION } from '../core/snapshot.js';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { BucketGuardNotice, RawBucketTable } = await import('../components/zones/BucketGuard.tsx');

const FX = JSON.parse(readFileSync(new URL('./fixtures/bucket-guard-live-2026-12.json', import.meta.url), 'utf8'));
const OPENAI = 'openai-ipo-closing-market-cap';

async function compute(slug) {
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
    return (await computeMarketRecord({ id: slug, prior: null })).record;
  } finally {
    globalThis.fetch = orig;
    console.warn = warn;
  }
}

// ── pure guard ────────────────────────────────────────────────────────────────────────────────

test("the band is D13's, one definition (core/bands.js); floor 5%, min tick 0.1¢", () => {
  assert.deepEqual([EXCLUSIVE_SUM_MIN, EXCLUSIVE_SUM_MAX, CONDITION_FLOOR, MIN_TICK], [0.8, 1.25, 0.05, 0.001]);
});

test('assessBucketMass: ordinary board → null; out of band → raw only', () => {
  const b = (ps) => ps.map((prob) => ({ prob, source: 'clob_midpoint' }));
  assert.equal(assessBucketMass(b([0.3, 0.4, 0.31])), null);
  assert.deepEqual(assessBucketMass(b([0.003, 0.002, 0.002])), {
    verdict: 'mass_out_of_band',
    raw_only: true,
    reason: 'bucket_mass_out_of_band',
    bucket_mass: 0.007,
  });
  assert.equal(assessBucketMass(b([0.9, 0.9])).verdict, 'mass_out_of_band'); // overround far above 1.25
});

test('assessBucketMass with an excluded leg: band on the whole board, then the condition floor', () => {
  const b = (ps) => ps.map((prob) => ({ prob, source: 'clob_midpoint' }));
  const ipo = assessBucketMass(b([0.001, 0.0015, 0.001, 0.001, 0.001, 0.0015]), [{ label: 'No IPO', prob: 0.9965, source: 'clob_midpoint' }]);
  assert.equal(ipo.verdict, 'condition_below_floor');
  assert.equal(ipo.raw_only, true);
  assert.equal(ipo.condition.probability, 0.0035);
  const cond = assessBucketMass(b([0.2, 0.25]), [{ label: 'No IPO', prob: 0.5 }]);
  assert.equal(cond.verdict, 'conditional');
  assert.equal(cond.raw_only, false);
  assert.equal(cond.condition.probability, 0.5);
  assert.equal(assessBucketMass(b([0.7]), [{ label: 'No IPO', prob: 0.7 }]).verdict, 'mass_out_of_band'); // 1.4 total
});

test('weightlessReason: min tick or one side of the book carries no shape weight', () => {
  assert.equal(weightlessReason({ prob: 0.001, source: 'clob_midpoint' }), 'min_tick');
  assert.equal(weightlessReason({ prob: 0.4, source: 'best_bid' }), 'one_sided');
  assert.equal(weightlessReason({ prob: 0.4, source: 'best_ask' }), 'one_sided');
  assert.equal(weightlessReason({ prob: 0.0015, source: 'clob_midpoint' }), null);
});

// ── live boards end to end ────────────────────────────────────────────────────────────────────

test('OpenAI IPO (live): no distribution — no median/IQR/mean, reliability LOW, no "confidence is high"', async () => {
  const rec = await compute(OPENAI);
  validateRecord(rec);
  assert.equal(rec.schema_version, SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, '2.7.0'); // asset.title 2.7.0 (PR 5.4); bucket fields since 2.3.0 (1.18.0); R8 bound fields since 2.4.0 (1.19.0); depth 2.5.0 (1.20.0); window bounds 2.6.0 (1.21.0)
  const d = rec.snapshot.derived;
  assert.equal(d.market_shape, 'bucket_pmf');
  assert.equal(d.implied_median, null);
  assert.equal(d.implied_mean, null);
  assert.deepEqual(d.iqr, { p25: null, p75: null });
  assert.deepEqual(d.mean, { central: null, low: null, high: null });
  assert.equal(d.markets, undefined);
  assert.equal(d.confidence.reliability.tier, 'low');
  assert.deepEqual(d.confidence.reliability.reasons, ['bucket_condition_below_floor']);
  assert.doesNotMatch(d.narrative, /confidence is high/i);
  assert.match(d.narrative, /at 0\.35%; no distribution to show/);
  assert.equal(d.bucket_guard.verdict, 'condition_below_floor');
  assert.equal(d.bucket_guard.condition.excluded[0].label, 'No IPO by December 31, 2026');
  assert.equal(d.buckets_raw.length, 6);
  assert.equal(rec.snapshot.raw_inputs.length, 6); // the excluded leg never enters raw_inputs (hash recipe unchanged)
});

test('Oura IPO (live): the same "no IPO ≈ 99%" family degrades the same way', async () => {
  const d = (await compute('oura-ipo-closing-market-cap')).snapshot.derived;
  assert.equal(d.bucket_guard.verdict, 'condition_below_floor');
  assert.equal(d.implied_median, null);
});

test('Perplexity IPO (live): a real conditional PMF — shown, labelled with its condition and market price', async () => {
  const rec = await compute('perplexity-ipo-closing-market-cap');
  validateRecord(rec);
  const d = rec.snapshot.derived;
  assert.equal(d.bucket_guard.verdict, 'conditional');
  assert.equal(d.bucket_guard.raw_only, false);
  assert.ok(d.bucket_guard.condition.probability >= CONDITION_FLOOR);
  assert.ok(Array.isArray(d.markets) && d.markets.length > 0);
  assert.match(d.narrative, /^Conditional on not "No IPO before 2028" \(market: \d+\.\d%\): /);
});

test('Jensen net worth (live): bucket prices far above 1 → raw prices only', async () => {
  const rec = await compute('jensen-huang-net-worth-on-december-31-2026');
  validateRecord(rec);
  const d = rec.snapshot.derived;
  assert.equal(d.bucket_guard.verdict, 'mass_out_of_band');
  assert.ok(d.bucket_guard.bucket_mass > EXCLUSIVE_SUM_MAX);
  assert.deepEqual(d.confidence.reliability.reasons, ['bucket_mass_out_of_band']);
  assert.equal(d.implied_median, null);
});

test('Amazon market cap (live, ordinary): unchanged — no guard field, the same median/mean as before the guard', async () => {
  const d = (await compute('amazons-market-cap-end-of-2026')).snapshot.derived;
  assert.equal(d.bucket_guard, undefined);
  assert.equal(d.weightless_buckets, undefined);
  assert.equal(d.buckets_raw, undefined);
  assert.ok(Math.abs(d.implied_median - 2.8075) < 1e-9, String(d.implied_median));
  assert.ok(Math.abs(d.implied_mean - 2.8181259222823405) < 1e-9, String(d.implied_mean));
});

test('Nvidia market cap (live, ordinary with min-tick tails): tails listed as weightless, distribution kept', async () => {
  const rec = await compute('nvidias-market-cap-end-of-2026');
  validateRecord(rec);
  const d = rec.snapshot.derived;
  assert.equal(d.bucket_guard, undefined);
  assert.deepEqual(
    d.weightless_buckets.map((w) => w.reason),
    ['min_tick', 'min_tick', 'min_tick'],
  );
  assert.ok(Array.isArray(d.markets) && d.markets.length > 0);
});

test('schema 2.3.0: a raw-only record may not carry markets[] or a median', async () => {
  const rec = await compute(OPENAI);
  const withMarkets = structuredClone(rec);
  withMarkets.snapshot.derived.markets = [{ label: '>$1T', threshold: 1, raw_prob: 0.5, adjusted_prob: 0.5, prob: 0.5, bucket_prob: 0.5 }];
  assert.throws(() => validateRecord(withMarkets), /Record invalid/);
  const withMedian = structuredClone(rec);
  withMedian.snapshot.derived.implied_median = 1;
  assert.throws(() => validateRecord(withMedian), /Record invalid/);
  const noRaw = structuredClone(rec);
  delete noRaw.snapshot.derived.buckets_raw;
  assert.throws(() => validateRecord(noRaw), /Record invalid/);
});

// ── UI ────────────────────────────────────────────────────────────────────────────────────────

test('BucketGuardNotice + RawBucketTable render the guard (react-dom/server)', async () => {
  const d = (await compute(OPENAI)).snapshot.derived;
  const notice = renderToStaticMarkup(createElement(BucketGuardNotice, { guard: d.bucket_guard }));
  assert.match(notice, /NO DISTRIBUTION/);
  assert.match(notice, /at 0\.35%; no distribution to show/);
  const table = renderToStaticMarkup(createElement(RawBucketTable, { buckets: d.buckets_raw }));
  assert.equal((table.match(/<tr>/g) ?? []).length, 1 + 6);
  assert.match(table, /ask only/);
  const p = (await compute('perplexity-ipo-closing-market-cap')).snapshot.derived;
  const cond = renderToStaticMarkup(createElement(BucketGuardNotice, { guard: p.bucket_guard }));
  assert.match(cond, /CONDITIONAL DISTRIBUTION/);
  assert.match(cond, /conditional on not .No IPO before 2028. \(market: \d+\.\d%, from the live price of that leg, which is not part of the hashed inputs\)/);
});
