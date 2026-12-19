// core/depth.js — executable order-book depth near the midpoint (methodology 1.20.0, DQ P1-8). Pure, no I/O.
//
// Why this exists: confidence's LIQUIDITY tier used gamma's aggregate `liquidity` figure, a single $ number for a
// whole book that says nothing about how much can be done NEAR the price a trader acts on. This reads the CLOB
// `/books` entry of the market's dominant leg and sums the resting $ (price × size) on each side within ±1¢ and
// ±5¢ of the book's own midpoint.
//
// Witness rule (D5): the midpoint is the mean of the best bid and the best ask of a TWO-SIDED book. A book with no
// bids or no asks has no midpoint, so it has no depth reading at all (null), never a one-sided or substituted one
// (D14: a missing half is never backfilled).

export const DEPTH_BANDS = Object.freeze({ near: 0.01, wide: 0.05 }); // ±1¢, ±5¢ of mid
const EPS = 1e-9; // price strings are decimal; compare band edges with a tolerance, never exact floats

const r2 = (x) => Math.round(x * 100) / 100;
const r6 = (x) => Math.round(x * 1e6) / 1e6;

/** Valid levels of one side: finite price strictly inside (0, 1), size > 0. Invalid levels are dropped. */
function levels(side) {
  if (!Array.isArray(side)) return [];
  const out = [];
  for (const l of side) {
    const price = Number(l?.price),
      size = Number(l?.size);
    if (!Number.isFinite(price) || !Number.isFinite(size) || price <= 0 || price >= 1 || size <= 0) continue;
    out.push({ price, size });
  }
  return out;
}

/**
 * Depth of one CLOB `/books` entry ({ bids:[{price,size}], asks:[{price,size}] }, strings, any order).
 * Returns { mid, spread, bid_1c, ask_1c, bid_5c, ask_5c } ($ notional, 2 dp; mid/spread 6 dp), or null when the
 * book is missing or one-sided (no midpoint exists → no depth reading; nothing is substituted).
 */
export function depthBands(book) {
  if (!book || typeof book !== 'object') return null;
  const bids = levels(book.bids),
    asks = levels(book.asks);
  if (bids.length === 0 || asks.length === 0) return null;
  const bestBid = Math.max(...bids.map((l) => l.price));
  const bestAsk = Math.min(...asks.map((l) => l.price));
  if (!(bestAsk > bestBid)) return null; // crossed / locked book: no honest midpoint
  const mid = (bestBid + bestAsk) / 2;
  const sumBids = (w) => bids.filter((l) => l.price >= mid - w - EPS).reduce((s, l) => s + l.price * l.size, 0);
  const sumAsks = (w) => asks.filter((l) => l.price <= mid + w + EPS).reduce((s, l) => s + l.price * l.size, 0);
  return {
    mid: r6(mid),
    spread: r6(bestAsk - bestBid),
    bid_1c: r2(sumBids(DEPTH_BANDS.near)),
    ask_1c: r2(sumAsks(DEPTH_BANDS.near)),
    bid_5c: r2(sumBids(DEPTH_BANDS.wide)),
    ask_5c: r2(sumAsks(DEPTH_BANDS.wide)),
  };
}

/** The executable depth at a band = the THINNER of its two halves (a trader must be able to enter and exit), or
 *  null when either half is missing (never one half standing in for the other). */
export function executableDepth(depth, band) {
  if (!depth) return null;
  const b = depth[`bid_${band}`],
    a = depth[`ask_${band}`];
  if (b == null || a == null || !Number.isFinite(b) || !Number.isFinite(a)) return null;
  return Math.min(b, a);
}

// Tier thresholds (methodology 1.20.0) are TICKET SIZES, fixed in $, not quantiles of the market population: a tier
// says whether a given order fits near the price both ways, which a relative cut can't promise. Survey of 52 live
// two-sided dominant-leg books (scripts/dry/depth-survey.mjs, 2026-12-18; notes/2026-12-quant-v2-design-active.md,
// "Changed constants + survey", row 4.6) put 10 HIGH / 15 MEDIUM / 27 LOW under these.
//   HIGH   : a $1,000 ticket within ±1¢ AND a $10,000 ticket within ±5¢   (±1¢ ≥ $1k and ±5¢ ≥ $10k)
//   MEDIUM : a $1,000 ticket within ±5¢                                    (±5¢ ≥ $1k)
//   LOW    : below (a $1,000 order moves the price more than 5¢ on one side)
export const DEPTH_NEAR_HIGH = 1_000;
export const DEPTH_WIDE_HIGH = 10_000;
export const DEPTH_WIDE_MEDIUM = 1_000;

const usd = (x) => `$${Math.round(x).toLocaleString('en-US')}`;

/**
 * LIQUIDITY signal from a derived.liquidity object's `depth` (see depthBands). Returns { tier, reason } (reason null
 * for HIGH) or NULL when no depth reading is present or either half of a band is missing: the caller then adds no
 * depth tier at all (D14). gamma's aggregate `book_depth` is never read here.
 */
export function depthSignal(liquidity) {
  const d = liquidity?.depth;
  if (!d) return null;
  const near = executableDepth(d, '1c'),
    wide = executableDepth(d, '5c');
  if (near == null || wide == null) return null;
  const what = `${usd(near)} within ±1¢, ${usd(wide)} within ±5¢ of mid`;
  if (near >= DEPTH_NEAR_HIGH && wide >= DEPTH_WIDE_HIGH) return { tier: 'high', reason: null };
  if (wide >= DEPTH_WIDE_MEDIUM) return { tier: 'medium', reason: `moderate executable depth (${what})` };
  return { tier: 'low', reason: `thin executable depth (${what})` };
}
