// test/depth-liquidity.test.js — PR 4.6 (methodology 1.20.0, DQ P1-8): the LIQUIDITY tier reads executable depth within
// ±1¢ / ±5¢ of mid from the dominant leg's CLOB /books entry, not gamma's aggregate `liquidity`; a missing half is
// never backfilled (D14).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depthBands, executableDepth, depthSignal, DEPTH_NEAR_HIGH, DEPTH_WIDE_HIGH, DEPTH_WIDE_MEDIUM } from '../core/depth.js';
import { scoreConfidence } from '../core/confidence.js';
import { scoreBinaryConfidence } from '../core/binary.js';
import { scoreCategoricalConfidence } from '../core/categorical.js';
import { scoreTouchConfidence } from '../core/touch-record.js';
import { fetchLeaderDepth, withDepth, setHttpTransport, ENDPOINTS } from '../core/fetch.js';

// A /books entry as CLOB sends it: strings, asks DESCENDING (best ask last), bids ascending.
const BOOK = {
  asset_id: 'T1',
  bids: [
    { price: '0.40', size: '10000' },
    { price: '0.44', size: '2000' },
    { price: '0.47', size: '1000' },
    { price: '0.48', size: '500' },
  ],
  asks: [
    { price: '0.60', size: '5000' },
    { price: '0.53', size: '1000' },
    { price: '0.50', size: '200' },
  ],
};

test('depthBands: $ notional per half within ±1¢ / ±5¢ of the book mid (hand-computed fixture)', () => {
  const d = depthBands(BOOK);
  // best bid 0.48, best ask 0.50 → mid 0.49, spread 0.02
  assert.equal(d.mid, 0.49);
  assert.equal(d.spread, 0.02);
  assert.equal(d.bid_1c, 240); // 0.48×500
  assert.equal(d.ask_1c, 100); // 0.50×200
  assert.equal(d.bid_5c, 240 + 470 + 880); // + 0.47×1000 + 0.44×2000 (0.44 = mid − 5¢ exactly: inclusive)
  assert.equal(d.ask_5c, 100 + 530); // + 0.53×1000 (0.60 is 11¢ out)
  assert.equal(executableDepth(d, '1c'), 100); // the thinner half
  assert.equal(executableDepth(d, '5c'), 630);
});

test('depthBands: invalid levels dropped; one-sided, empty, crossed or missing books → null (no midpoint, D5)', () => {
  assert.equal(depthBands(null), null);
  assert.equal(depthBands({ bids: [], asks: [] }), null);
  assert.equal(depthBands({ bids: BOOK.bids, asks: [] }), null); // no asks: no mid
  assert.equal(depthBands({ bids: [], asks: BOOK.asks }), null); // no bids: no mid
  assert.equal(depthBands({ bids: [{ price: '0.52', size: '10' }], asks: [{ price: '0.50', size: '10' }] }), null); // crossed
  const d = depthBands({
    bids: [
      { price: 'x', size: '5' },
      { price: '0.30', size: '0' },
      { price: '0.49', size: '100' },
    ],
    asks: [
      { price: '1', size: '9' },
      { price: '0.51', size: '100' },
    ],
  });
  assert.deepEqual(d, { mid: 0.5, spread: 0.02, bid_1c: 49, ask_1c: 51, bid_5c: 49, ask_5c: 51 });
});

const depth = (near, wide) => ({ mid: 0.5, spread: 0.01, bid_1c: near, ask_1c: near, bid_5c: wide, ask_5c: wide });

test('depthSignal tiers: HIGH = $1k within ±1¢ and $10k within ±5¢; MEDIUM = $1k within ±5¢; LOW below', () => {
  assert.equal(DEPTH_NEAR_HIGH, 1_000);
  assert.equal(DEPTH_WIDE_HIGH, 10_000);
  assert.equal(DEPTH_WIDE_MEDIUM, 1_000);
  assert.deepEqual(depthSignal({ depth: depth(1_000, 10_000) }), { tier: 'high', reason: null }); // both edges inclusive
  assert.equal(depthSignal({ depth: depth(999, 10_000) }).tier, 'medium'); // ±1¢ short
  assert.equal(depthSignal({ depth: depth(5_000, 9_999) }).tier, 'medium'); // ±5¢ short
  const m = depthSignal({ depth: depth(200, 1_000) });
  assert.equal(m.tier, 'medium');
  assert.equal(m.reason, 'moderate executable depth ($200 within ±1¢, $1,000 within ±5¢ of mid)');
  const l = depthSignal({ depth: depth(10, 999) });
  assert.equal(l.tier, 'low');
  assert.match(l.reason, /^thin executable depth \(\$10 within ±1¢, \$999 within ±5¢ of mid\)$/);
  // the THINNER half rules: a deep bid side does not rescue a thin ask side
  assert.equal(depthSignal({ depth: { ...depth(50_000, 500_000), ask_5c: 300, ask_1c: 300 } }).tier, 'low');
});

test('D14: a missing depth half → no liquidity tier from it, never a substituted value', () => {
  // a half missing at either band → null signal (the other half or band never stands in for it)
  for (const k of ['bid_1c', 'ask_1c', 'bid_5c', 'ask_5c']) {
    assert.equal(depthSignal({ depth: { ...depth(50_000, 500_000), [k]: null } }), null, k);
    const { [k]: _drop, ...rest } = depth(50_000, 500_000);
    assert.equal(depthSignal({ depth: rest }), null, `${k} absent`);
  }
  // …and gamma's aggregate figure is not substituted either: a record carrying ONLY book_depth gets no depth tier,
  // scoring exactly like a record with no depth information at all.
  const base = {
    markets: Array.from({ length: 16 }, (_, i) => ({ threshold: i })),
    rawInputs: Array.from({ length: 16 }, () => ({ best_bid: '0.49', best_ask: '0.51' })),
  };
  const vol = { volume_24hr: 80_000, volume_1wk: 300_000 };
  const none = scoreConfidence({ ...base, windowedVolume: vol });
  const gammaOnly = scoreConfidence({ ...base, windowedVolume: { ...vol, book_depth: 1_000 } });
  const halfMissing = scoreConfidence({ ...base, windowedVolume: { ...vol, depth: { ...depth(10, 10), ask_5c: null } } });
  assert.deepEqual(gammaOnly, none);
  assert.deepEqual(halfMissing, none);
  assert.equal(none.liquidity.tier, 'high');
  assert.ok(!none.liquidity.reasons.some((r) => /depth|order book/.test(r)));
});

test('every scorer reads depth worst-of in LIQUIDITY only (ladder, binary, categorical, touch)', () => {
  const thin = { volume_24hr: 80_000, volume_1wk: 300_000, depth: depth(20, 300) };
  const deep = { volume_24hr: 80_000, volume_1wk: 300_000, depth: depth(20_000, 200_000) };
  const ladder = (w) =>
    scoreConfidence({
      markets: Array.from({ length: 16 }, (_, i) => ({ threshold: i })),
      rawInputs: Array.from({ length: 16 }, () => ({ best_bid: '0.49', best_ask: '0.51' })),
      windowedVolume: w,
    });
  const binary = (w) => scoreBinaryConfidence({ probability: 0.5, bestBid: '0.49', bestAsk: '0.51', totalVolume: 5_000_000, windowedVolume: w });
  const cat = (w) =>
    scoreCategoricalConfidence({
      rawInputs: [
        { best_bid: '0.59', best_ask: '0.61' },
        { best_bid: '0.39', best_ask: '0.41' },
      ],
      totalVolume: 5_000_000,
      windowedVolume: w,
      entropy: 0.3,
      dominantProb: 0.6,
    });
  const touch = (w) => scoreTouchConfidence({ rawInputs: [{ best_bid: '0.49', best_ask: '0.51' }], totalVolume: 5_000_000, windowedVolume: w });
  for (const [name, f] of [
    ['ladder', ladder],
    ['binary', binary],
    ['categorical', cat],
    ['touch', touch],
  ]) {
    const t = f(thin),
      d = f(deep);
    assert.equal(t.liquidity.tier, 'low', name);
    assert.ok(
      t.liquidity.reasons.some((r) => /thin executable depth/.test(r)),
      name,
    );
    assert.notEqual(d.liquidity.tier, 'low', name);
    assert.deepEqual(t.reliability, d.reliability, `${name}: depth never touches RELIABILITY`);
  }
});

test('withDepth: omit-when-absent (liquidity unchanged without a reading; depth-only object when no volume data)', () => {
  const liq = { volume_24hr: 1, volume_1wk: 2, volume_all: 3 };
  assert.equal(withDepth(liq, null), liq);
  assert.equal(withDepth(null, null), null);
  assert.deepEqual(withDepth(null, { mid: 0.5 }), { depth: { mid: 0.5 } });
  assert.deepEqual(withDepth(liq, { mid: 0.5 }), { ...liq, depth: { mid: 0.5 } });
});

/** A transport that records /books calls and answers them from `books` (or throws). */
function booksTransport(books, { fail = false } = {}) {
  const calls = [];
  return {
    calls,
    getJson: async (url) => {
      throw new Error(`unexpected GET ${url}`);
    },
    postJson: async (url, body) => {
      calls.push({ url, body });
      if (url !== ENDPOINTS.books) throw new Error(`unexpected POST ${url}`);
      if (fail) throw new Error(`${url} → 503 Service Unavailable`);
      return body.map((b) => books[b.token_id]).filter(Boolean);
    },
  };
}

test('fetchLeaderDepth: one /books POST for the most-traded OPEN leg; closed / not-accepting legs never lead', async () => {
  const t = booksTransport({ B: { ...BOOK, asset_id: 'B' } });
  const prev = setHttpTransport(t);
  try {
    const d = await fetchLeaderDepth([
      { token_id: 'A', volume: 9_000_000, closed: true }, // most traded but closed
      { token_id: 'C', volume: 8_000_000, accepting_orders: false }, // not accepting orders
      { token_id: 'B', volume: 50_000 }, // the dominant OPEN leg
      { token_id: 'D', volume: 10 },
    ]);
    assert.equal(t.calls.length, 1);
    assert.deepEqual(t.calls[0].body, [{ token_id: 'B' }]);
    assert.equal(d.token_id, 'B');
    assert.ok(Number.isFinite(Date.parse(d.as_of)));
    assert.equal(d.bid_5c, 1590);
  } finally {
    setHttpTransport(prev);
  }
});

test('fetchLeaderDepth: a failed /books call or a one-sided book → null (logged), never a substitute', async () => {
  const warn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(' '));
  const legs = [{ token_id: 'B', volume: 1, book_depth: 500_000 }];
  try {
    let prev = setHttpTransport(booksTransport({}, { fail: true }));
    assert.equal(await fetchLeaderDepth(legs), null);
    setHttpTransport(prev);
    prev = setHttpTransport(booksTransport({ B: { asset_id: 'B', bids: [], asks: BOOK.asks } }));
    assert.equal(await fetchLeaderDepth(legs), null);
    setHttpTransport(prev);
    prev = setHttpTransport(booksTransport({}));
    assert.equal(await fetchLeaderDepth(legs), null); // token missing from the reply
    setHttpTransport(prev);
    assert.equal(await fetchLeaderDepth([]), null);
    assert.equal(warned.length, 3);
    assert.ok(warned.every((w) => w.startsWith('[depth]')));
  } finally {
    console.warn = warn;
  }
});

test('schema >= 2.5.0: derived.liquidity.depth validates when present and is optional (omit-when-absent)', async () => {
  const { SCHEMA_VERSION } = await import('../core/snapshot.js');
  const { default: schema } = await import('../core/schema/record.schema.json', { with: { type: 'json' } });
  assert.ok(['2.5.0', '2.6.0', '2.7.0'].includes(SCHEMA_VERSION));
  const liq = schema.properties.snapshot.properties.derived.properties.liquidity;
  assert.deepEqual(liq.properties.depth.required, ['token_id', 'as_of', 'mid', 'spread', 'bid_1c', 'ask_1c', 'bid_5c', 'ask_5c']);
  assert.equal(liq.required, undefined); // depth itself is optional
});

test('priceAgeLabel: minute resolution beside every acted-on price; null when an instant is unknown', async () => {
  const { priceAgeLabel } = await import('../lib/format-detail.mjs');
  const at = '2026-12-18T12:00:00.000Z',
    t = Date.parse(at);
  assert.equal(priceAgeLabel(at, t), 'as of <1 min ago');
  assert.equal(priceAgeLabel(at, t - 5_000), 'as of <1 min ago'); // client clock slightly behind
  assert.equal(priceAgeLabel(at, t + 59_999), 'as of <1 min ago');
  assert.equal(priceAgeLabel(at, t + 60_000), 'as of 1 min ago');
  assert.equal(priceAgeLabel(at, t + 47 * 60_000), 'as of 47 min ago');
  assert.equal(priceAgeLabel(at, t + 60 * 60_000), 'as of 1 h ago');
  assert.equal(priceAgeLabel(at, t + 192 * 60_000), 'as of 3 h 12 min ago');
  assert.equal(priceAgeLabel(at, t + 24 * 3_600_000), 'as of 1 d ago');
  assert.equal(priceAgeLabel(at, t + 52 * 3_600_000), 'as of 2 d 4 h ago');
  assert.equal(priceAgeLabel(null, t), null);
  assert.equal(priceAgeLabel('nope', t), null);
  assert.equal(priceAgeLabel(at, NaN), null);
});

test('depthLabel: the volume card shows the thinner half at each band, or nothing without a two-sided reading', async () => {
  const { depthLabel } = await import('../lib/format-detail.mjs');
  assert.equal(depthLabel({ depth: { mid: 0.5, spread: 0.01, bid_1c: 1_500, ask_1c: 1_200, bid_5c: 40_000, ask_5c: 52_000 } }), '±1¢ $1K · ±5¢ $40K');
  assert.equal(depthLabel({ book_depth: 90_000 }), null); // gamma's figure is not relabelled as executable depth
  assert.equal(depthLabel(null), null);
});
