// test/shape-registry.test.js — PR 3.5 (CQ P1-1): one ordered shape registry (core/shapes/index.js).
//
// Pins: (1) the precedence order; (2) the registry router is the pre-registry if-chain, verdict for verdict, on
// every live fixture event and on a combinatorial sweep of live leg wordings (the ORACLE below is a verbatim copy of
// the pre-3.5 ladderShapeFromMarkets / marketShapeFromMarkets / marketShapeFromEvent bodies); (3) dispatch tables
// fail loud when out of step with the registry; (4) probe and backfill now route through the SAME router as compute
// (a proven deadline ladder reaches them as deadline_cdf and maps to the categorical status / backfill builders);
// (5) history and the rail read per-kind facts (headline mode, derived.kind stamp) from the registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import { shapes, shapeKinds, shapeByKind, routeMarkets, routeEvent, coverRegistry } from '../core/shapes/index.js';
import { marketShapeFromEvent, marketShapeFromMarkets, ladderShapeFromMarkets, survivalLadder, dateOnlyLadder, parseClobTokenIds } from '../core/fetch.js';
import { parseBucketLeg } from '../core/bucket.js';
import { proveLadder } from '../core/timing/proof.js';
import { probeLifecycle } from '../lib/compute.mjs';
import { fetchBackfillMeta } from '../lib/backfill.mjs';
import { headlineValue, buildHistoryRow } from '../lib/market-history.mjs';
import { headlineDisplay } from '../lib/market-scan.mjs';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const clone = (x) => JSON.parse(JSON.stringify(x));

// ── the ORACLE: the pre-registry router, copied verbatim (only renamed) ─────────────────────────────────────────
const O_THRESHOLD_RE = /\$(\d+\.?\d*)/;
const O_TOUCH_RE = /\((?:LOW|HIGH)\)/;
const O_TOUCH_VERB_RE = /\b(?:reach|dip to)\s*\$\s*\d/i;
const O_BUCKET_RE = /\bbetween\b/i;
function oracleLadder(markets) {
  if (!Array.isArray(markets) || markets.length === 0) throw new Error('Gamma event contained no markets');
  const questions = markets.map((m) => m?.question ?? '');
  if (questions.some((qn) => O_TOUCH_RE.test(qn))) return 'directional_touch';
  if (questions.filter((qn) => O_TOUCH_VERB_RE.test(qn)).length >= 2) return 'directional_touch';
  if (questions.filter((qn) => O_BUCKET_RE.test(qn) && parseBucketLeg(qn) != null).length >= 2) return 'bucket_pmf';
  if (questions.every((qn) => O_THRESHOLD_RE.test(qn))) {
    if (survivalLadder(questions)) return 'survival';
    if (dateOnlyLadder(questions)) return 'categorical';
    return 'unsupported';
  }
  if (questions.some((qn) => O_THRESHOLD_RE.test(qn))) return 'unsupported';
  return 'categorical';
}
function oracleText(markets) {
  if (!Array.isArray(markets) || markets.length === 0) throw new Error('Gamma event contained no markets');
  if (markets.length === 1) return 'binary';
  return oracleLadder(markets);
}
/** The pre-registry marketShapeFromEvent for priorProof = null (the prior/R13 paths are pinned by
 *  test/deadline-cdf-routing.test.js, which runs unchanged against the registry). */
function oracleEvent(event, now) {
  const markets = event?.markets;
  if (Array.isArray(markets) && markets.length >= 2) {
    try {
      const proof = proveLadder(event, now);
      if (proof) return { shape: 'deadline_cdf', proof };
    } catch {
      /* logged + treated as not proven */
    }
  }
  return { shape: oracleText(markets) };
}

/** Every gamma-shaped event (markets[] with question text) in the committed live fixtures. */
function fixtureEvents() {
  const out = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o.markets) && o.markets.length && o.markets.every((m) => m && typeof m.question === 'string')) out.push(o);
    for (const v of Object.values(o)) walk(v);
  };
  const dir = new URL('./fixtures/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) walk(JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
  return out;
}

const quiet = (fn) => {
  const w = console.warn,
    e = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.warn = w;
    console.error = e;
  }
};
const verdict = (fn) => {
  try {
    return fn();
  } catch (e) {
    return `throw:${e.message}`;
  }
};

// ── 1. precedence ────────────────────────────────────────────────────────────────────────────────────────────────
test('registry order = routing precedence: deadline_cdf, binary, touch, bucket, survival, unsupported, categorical', () => {
  assert.deepEqual([...shapeKinds()], ['deadline_cdf', 'binary', 'directional_touch', 'bucket_pmf', 'survival', 'unsupported', 'categorical']);
  assert.equal(shapes()[0].route, 'proof');
  assert.ok(
    shapes()
      .slice(1)
      .every((s) => s.route === 'text'),
  );
  assert.equal(shapes().at(-1).kind, 'categorical'); // the catch-all is last
  for (const k of shapeKinds()) assert.equal(shapeByKind(k).kind, k);
  assert.equal(shapeByKind('threshold_ladder'), null);
});

// ── 2. the registry router IS the old if-chain ──────────────────────────────────────────────────────────────────
test('every live fixture event: marketShapeFromEvent / marketShapeFromMarkets / ladderShapeFromMarkets match the pre-registry router', () => {
  const events = fixtureEvents();
  assert.ok(events.length >= 15, `fixture events found: ${events.length}`);
  const seen = new Set();
  for (const ev of events) {
    const got = quiet(() => verdict(() => marketShapeFromEvent(ev, null, NOW)));
    const want = quiet(() => verdict(() => oracleEvent(ev, NOW)));
    assert.deepEqual(got, want, ev.slug ?? ev.id);
    assert.equal(
      verdict(() => marketShapeFromMarkets(ev.markets)),
      verdict(() => oracleText(ev.markets)),
      ev.slug,
    );
    assert.equal(
      verdict(() => ladderShapeFromMarkets(ev.markets)),
      verdict(() => oracleLadder(ev.markets)),
      ev.slug,
    );
    seen.add(typeof got === 'string' ? got : got.shape);
  }
  for (const k of ['deadline_cdf', 'survival', 'categorical']) assert.ok(seen.has(k), `fixtures exercise ${k}`);
});

test('combinatorial sweep of live leg wordings: text router == pre-registry router (incl. 1-leg ladder calls)', () => {
  const pool = [
    'Will SpaceX IPO close above $1.8T?',
    'Will SpaceX IPO close above $2T?',
    'Will SpaceX IPO close above $2.4T?',
    'Will Bitcoin reach $150,000 in December?',
    'Will Bitcoin dip to $80,000 in December?',
    'Will Bitcoin reach $200,000 in December?',
    'Will WTI Crude Oil (WTI) hit (HIGH) $80 in December?',
    'Will WTI Crude Oil (WTI) hit (LOW) $60 in December?',
    'Will Bitcoin be between $90,000 and $95,000 on December 31?',
    'Will Bitcoin be between $95,000 and $100,000 on December 31?',
    'Will Bitcoin be above $100,000 on December 31?',
    'Will the Fed cut rates by March 2027?',
    'Will the Fed cut rates by June 2027?',
    'Will Bitcoin hit $150k by March 31, 2027?',
    'Will Bitcoin hit $150k by June 30, 2027?',
    'Will Rachel Reeves be the next Chancellor?',
    'Will Ed Miliband be the next Chancellor?',
    'Will Elon Musk hit $1m before GTA VI?',
    'Will X resign and the cap be above $4T?',
    'Will MSTR close at $104 or above on August 7?',
    'Will MSTR close at $120 or above on August 7?',
    'Will it be above $900 B?',
    'Will UK GDP growth be between 1% and 2% in 2026?',
    'Will UK GDP growth be between 2% and 3% in 2026?',
    'Not IPO',
  ];
  const mk = (qs) => qs.map((question) => ({ question }));
  let n = 0;
  for (let i = 0; i < pool.length; i++) {
    for (let j = 0; j < pool.length; j++) {
      for (const k of [null, (i + j) % pool.length, (i * 7 + j * 3) % pool.length]) {
        const qs = [pool[i], pool[j], ...(k == null ? [] : [pool[k]])];
        const m = mk(qs);
        assert.equal(
          verdict(() => marketShapeFromMarkets(m)),
          verdict(() => oracleText(m)),
          qs.join(' | '),
        );
        assert.equal(
          verdict(() => ladderShapeFromMarkets(m)),
          verdict(() => oracleLadder(m)),
          qs.join(' | '),
        );
        n++;
      }
    }
    const one = mk([pool[i]]);
    assert.equal(marketShapeFromMarkets(one), 'binary');
    assert.equal(
      verdict(() => ladderShapeFromMarkets(one)),
      verdict(() => oracleLadder(one)),
      pool[i],
    ); // binary skipped
  }
  assert.ok(n > 1500);
  for (const bad of [[], undefined, null]) {
    assert.throws(() => routeMarkets(bad), /no markets/);
    assert.throws(() => routeEvent({ markets: bad }, null, NOW), /no markets/);
  }
});

// ── 3. dispatch tables stay in step ──────────────────────────────────────────────────────────────────────────────
test('coverRegistry fails loud on a missing or unknown kind, honours except', () => {
  const full = Object.fromEntries(shapeKinds().map((k) => [k, () => k]));
  assert.equal(coverRegistry('t', { ...full }).binary(), 'binary');
  const { survival: _s, ...noSurvival } = full;
  assert.throws(() => coverRegistry('t', noSurvival), /missing: survival/);
  assert.throws(() => coverRegistry('t', { ...full, mystery: () => 0 }), /unknown: mystery/);
  const { unsupported: _u, ...noUnsupported } = full;
  assert.ok(coverRegistry('t', noUnsupported, { except: ['unsupported'] }));
});

// ── 4. probe + backfill use the compute router ──────────────────────────────────────────────────────────────────
const FX = JSON.parse(readFileSync(new URL('./fixtures/timing-proof-live.json', import.meta.url), 'utf8'));

/** Stub global fetch: every gamma /events GET → [event]; records the URLs. Pins Date.now to NOW so the probe /
 *  backfill router (which proves with the wall clock) sees the same proof as the assertion above. */
async function withGamma(event, fn) {
  const orig = globalThis.fetch;
  const realNow = Date.now;
  Date.now = () => NOW;
  const urls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    urls.push(u);
    if (!u.startsWith('https://gamma-api.polymarket.com/events')) throw new Error(`unexpected fetch ${u}`);
    return { ok: true, status: 200, statusText: 'OK', json: async () => [clone(event)] };
  };
  try {
    return { out: await fn(), urls };
  } finally {
    globalThis.fetch = orig;
    Date.now = realNow;
  }
}

test('a proven deadline ladder: the old text router said categorical; probe/backfill now see deadline_cdf', () => {
  const ev = FX.by_ladder;
  assert.equal(marketShapeFromMarkets(ev.markets), 'categorical');
  assert.equal(quiet(() => routeEvent(ev, null, NOW)).shape, 'deadline_cdf');
  assert.equal(shapeByKind('deadline_cdf').backfillAs, 'categorical');
});

test("probeLifecycle (default deps) on a proven ladder: deadline_cdf → the categorical status rows (= compute's all_legs)", async () => {
  const ev = FX.by_ladder;
  const { out } = await withGamma(ev, () => quiet(() => probeLifecycle(ev.slug ?? 'catena')));
  const withBook = ev.markets.filter((m) => parseClobTokenIds(m));
  assert.equal(out.status.length, withBook.length);
  out.status.forEach((r, i) => {
    assert.equal(r.threshold, i);
    assert.equal(r.closed, withBook[i].closed === true);
  });
  assert.ok(['OPEN', 'CLOSED_PENDING', 'RESOLVED'].includes(out.lifecycle.state));
});

test('fetchBackfillMeta on a proven ladder: categorical legs (unchanged output vs the old router)', async () => {
  const ev = FX.by_ladder;
  const { out } = await withGamma(ev, () => quiet(() => fetchBackfillMeta(ev.slug ?? 'catena')));
  assert.equal(out.kind, 'categorical');
  assert.equal(out.tokenIds.length, ev.markets.filter((m) => parseClobTokenIds(m)).length);
});

// ── 5. history + rail read per-kind facts from the registry ─────────────────────────────────────────────────────
test('history headlineValue by registry headline mode (legacy kinds read implied_median)', () => {
  const row = { probability: 0.1, dominant_prob: 0.2, touch_range_lo: 1, touch_range_hi: 3, implied_median: 9 };
  const want = {
    binary: 0.1,
    categorical: 0.2,
    deadline_cdf: 0.2,
    directional_touch: 2,
    survival: 9,
    bucket_pmf: 9,
    threshold_ladder: 9,
    unsupported: 9,
    mystery: 9,
  };
  for (const [kind, v] of Object.entries(want)) assert.equal(headlineValue({ ...row, kind }), v, kind);
  assert.equal(headlineValue({ kind: 'directional_touch', touch_range_lo: null, touch_range_hi: 4 }), 4);
  assert.equal(headlineValue(null), null);
});

test('buildHistoryRow: kind from derived.kind only where the registry says the shape stamps it', () => {
  const rec = (derived) => ({ snapshot: { derived } });
  for (const k of ['binary', 'categorical', 'deadline_cdf', 'directional_touch']) assert.equal(buildHistoryRow('m', rec({ kind: k }), 'd', 'cron').kind, k);
  assert.equal(buildHistoryRow('m', rec({ market_shape: 'bucket_pmf' }), 'd', 'cron').kind, 'bucket_pmf');
  assert.equal(buildHistoryRow('m', rec({}), 'd', 'cron').kind, 'survival');
  assert.equal(buildHistoryRow('m', rec({ kind: 'survival', market_shape: 'bucket_pmf' }), 'd', 'cron').kind, 'bucket_pmf');
  const cdf = buildHistoryRow('m', rec({ kind: 'deadline_cdf', legs: [{ label: 'A', adjusted_probability: 0.3 }, { label: 'B' }] }), 'd', 'cron');
  assert.deepEqual([cdf.dominant_outcome, cdf.dominant_prob], ['A', 0.3]);
});

test('rail headlineDisplay by registry headline mode', () => {
  assert.equal(headlineDisplay('binary', 0.426, null), '43%');
  assert.equal(headlineDisplay('directional_touch', null, { snapshot: { derived: { implied_range: { low_label: '$60', high_label: '$80' } } } }), '$60–$80');
  assert.equal(headlineDisplay('categorical', null, { snapshot: { derived: { exclusivity: { headline: { raw_probability: 0.5 } } } } }), '50%');
  assert.equal(headlineDisplay('deadline_cdf', null, { snapshot: { derived: { legs: [{ adjusted_probability: 0.2 }, {}] } } }), '20%');
  assert.equal(headlineDisplay('threshold_ladder', null, { snapshot: { derived: { markets: [] } } }), '—');
});
