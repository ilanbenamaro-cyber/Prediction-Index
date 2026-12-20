// test/market-title.test.js — the market page title (PR 5.4, VX P1-14): the exchange's own title (asset.title, schema
// 2.7.0) is used, never a slug-cased one when a title exists, and "___" / "..." placeholders are replaced by the legs'
// range. Pure (lib/format-detail.mjs); the gallery fixtures are checked too, so no shown market reads like a slug.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { marketTitle, titleRangeOf, fillTitlePlaceholder, titleFromSlug } from '../lib/format-detail.mjs';
import { assetOf, gammaTitle } from '../core/market-config.js';
import { validateRecord } from '../core/validate.js';

const RECORDS = JSON.parse(readFileSync(new URL('./fixtures/gallery/market-records.json', import.meta.url), 'utf8')).records;
const slugCased = (s) => /^[A-Z0-9][a-z0-9]*( [A-Z0-9][a-z0-9]*)+$/.test(s);

test('assetOf: title is kept only when it is a real title (omit-when-absent, never the slug fallback)', () => {
  const base = { id: 'ink-fdv', event_slug: 'ink-fdv', name: 'ink-fdv', platform: 'p', market_url: null, resolves: null };
  assert.equal('title' in assetOf(base), false);
  assert.equal('title' in assetOf({ ...base, title: 'ink-fdv' }), false, 'the slug a fetcher falls back to is not a title');
  assert.equal('title' in assetOf({ ...base, title: '   ' }), false);
  assert.equal(assetOf({ ...base, title: ' Ink FDV above ___? ' }).title, 'Ink FDV above ___?');
  assert.equal(gammaTitle(null, 'x'), null);
});

test('fillTitlePlaceholder: "___" and a trailing "..." become the range; no range → an ellipsis, never underscores', () => {
  assert.equal(fillTitlePlaceholder('Ink FDV above ___ one day after launch?', '$250M–$1B'), 'Ink FDV above $250M–$1B one day after launch?');
  assert.equal(
    fillTitlePlaceholder('Will Noble launch a token by ___?', 'Dec 31, 2026 – Jun 30, 2027'),
    'Will Noble launch a token by Dec 31, 2026 – Jun 30, 2027?',
  );
  assert.equal(fillTitlePlaceholder('Will Satoshi move any Bitcoin by...?', 'Dec 31, 2026'), 'Will Satoshi move any Bitcoin by Dec 31, 2026?');
  assert.equal(fillTitlePlaceholder('Will Satoshi move any Bitcoin by…?', 'Dec 31, 2026'), 'Will Satoshi move any Bitcoin by Dec 31, 2026?');
  assert.equal(fillTitlePlaceholder('Ink FDV above ___?', null), 'Ink FDV above …?');
  assert.equal(fillTitlePlaceholder('How many Fed rate cuts in 2026?', '$1–$2'), 'How many Fed rate cuts in 2026?', 'no placeholder → unchanged');
});

test('titleRangeOf: ladder thresholds, deadline dates, touch levels; none for categorical and binary', () => {
  assert.equal(titleRangeOf(RECORDS.survival), '$0.1B–$3B');
  assert.equal(titleRangeOf(RECORDS['deadline-cdf']), 'Dec 31, 2026 – Jun 30, 2027');
  assert.equal(titleRangeOf(RECORDS.touch), '$60–$100');
  assert.equal(titleRangeOf(RECORDS.categorical), null);
  assert.equal(titleRangeOf(RECORDS.binary), null);
});

test('marketTitle: asset.title wins over name; placeholder filled from the record', () => {
  assert.equal(marketTitle(RECORDS.survival, 'ink-fdv-above-one-day-after-launch'), 'Ink FDV above $0.1B–$3B one day after launch?');
  assert.equal(marketTitle(RECORDS['deadline-cdf'], 'will-noble-launch-a-token-by'), 'Will Noble launch a token by Dec 31, 2026 – Jun 30, 2027?');
  assert.equal(marketTitle(RECORDS.categorical, 'how-many-fed-rate-cuts-in-2026'), 'How many Fed rate cuts in 2026?');
});

test('marketTitle: a legacy record with no title keeps its real name; slug-casing is only the last resort', () => {
  assert.equal(marketTitle({ asset: { id: 'x', name: 'Amazon market cap?' } }, 'x'), 'Amazon market cap?');
  assert.equal(marketTitle({ asset: { id: 'ink-fdv', name: 'ink-fdv' } }, 'ink-fdv'), titleFromSlug('ink-fdv'));
});

test('schema 2.7.0 accepts asset.title and rejects an empty one', () => {
  validateRecord(RECORDS.survival);
  assert.throws(() => validateRecord({ ...RECORDS.survival, asset: { ...RECORDS.survival.asset, title: '' } }), /title/);
});

test('every gallery market fixture carries a gamma title, validates, and never renders slug-cased or with "___"', () => {
  for (const [shape, rec] of Object.entries(RECORDS)) {
    assert.ok(rec.asset.title, `${shape}: asset.title missing`);
    if (rec.snapshot.raw_inputs.length) validateRecord(rec); // the hand-built touch fixture has no raw inputs
    const t = marketTitle(rec, rec.asset.id);
    assert.ok(!slugCased(t), `${shape}: slug-cased title "${t}"`);
    assert.ok(!/_{2,}/.test(t), `${shape}: placeholder left in "${t}"`);
    assert.notEqual(t, titleFromSlug(rec.asset.id), `${shape}: fell back to the slug`);
  }
});

test('the tab title says what the heading says: asset.title with its blank filled (lib/page-titles.mjs)', async () => {
  const { marketTitle: tabTitle } = await import('../lib/page-titles.mjs');
  const rec = RECORDS['deadline-cdf'];
  assert.equal(tabTitle(rec, rec.asset.id, marketTitle(rec, rec.asset.id)), 'Will Noble launch a token by Dec 31, 2026 – Jun 30, 2027?');
  assert.equal(tabTitle({ asset: { id: 'x', name: 'x', title: 'Gamma title?' } }, 'x'), 'Gamma title?', 'asset.title beats a slug-shaped name');
});
