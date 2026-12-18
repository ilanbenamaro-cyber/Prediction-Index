// core/fetch.js — the product's provenance-aware fetcher.
//
// Why this exists: the canonical record must carry exactly what Polymarket
// returned, so consumers can verify the derived numbers against unaltered
// inputs. This fetches three public, auth-free endpoints and distils them into
// `raw_inputs` (one row per threshold, values kept as the API's literal strings)
// plus a reproducible sha256 over the canonical serialization of those inputs.
//
// (api.js stays the lighter fetcher for the local CLI; this is the richer one
// that also pulls best bid/ask for the liquidity/confidence signal.)

import { createHash } from 'node:crypto';
import { thresholdRegExp, labelGt } from './market-config.js';
import { parseBucketLeg, buildPmfLadder } from './bucket.js';
import { assessBucketMass, weightlessReason } from './bucket-guard.js';
import { parseTouchLeg, impliedRange } from './touch.js';
import { settledYesStr } from './settlement.js';
import { deriveUnit, parseMoney } from './money.js';
import { isBoundSource, boundSide } from './confidence.js';
import { thresholdTemplate, dateMask } from './text/templates.js';
// Cycle note: timing/proof.js (via edges/structure.js) imports this module back; safe because both sides use only
// hoisted function declarations at call time, never at module evaluation.
import { proveLadder, reproveLadder, liveLegIds } from './timing/proof.js';

const EVENT_SLUG = 'spacex-ipo-closing-market-cap-above';
export const ENDPOINTS = {
  gamma: `https://gamma-api.polymarket.com/events?slug=${EVENT_SLUG}`,
  midpoints: 'https://clob.polymarket.com/midpoints',
  prices: 'https://clob.polymarket.com/prices',
  lastTrade: 'https://clob.polymarket.com/last-trade-price',
};
const lastTradeUrl = (token) => `${ENDPOINTS.lastTrade}?token_id=${token}`;
const THRESHOLD_RE = /\$(\d+\.?\d*)/;

export const ASSET = {
  id: 'spacex-ipo-market-cap',
  name: 'SpaceX IPO closing market cap',
  platform: 'polymarket',
  market_url: 'https://polymarket.com/event/spacex-ipo-closing-market-cap-above',
  resolves: '2027-12-31',
};

/**
 * Canonical JSON serialization of raw_inputs: fixed key order, ascending by
 * threshold. Both the build (node) and the dashboard (browser) reproduce this
 * exact string, so the sha256 verifies anywhere. Keep this in sync with the
 * browser-side verifier in docs/index.html.
 */
export function canonicalizeRawInputs(rawInputs) {
  const ordered = [...rawInputs]
    .sort((a, b) => a.threshold - b.threshold)
    .map((r) => ({
      token_id: r.token_id,
      threshold: r.threshold,
      midpoint: r.midpoint,
      best_bid: r.best_bid,
      best_ask: r.best_ask,
      volume: r.volume,
    }));
  return JSON.stringify(ordered);
}

export function hashRawInputs(rawInputs) {
  return createHash('sha256').update(canonicalizeRawInputs(rawInputs)).digest('hex');
}

// ── windowed volume (Increment 1) ────────────────────────────────────────────
// All-time cumulative volume is a poor liquidity proxy (a market dormant for months but heavily
// traded last year reads identical to an active one). Gamma also returns WINDOWED volume per leg
// (`volume24hr`, `volume1wk`). These are SUPPLEMENTARY: they go into a derived.liquidity object,
// NEVER into raw_inputs — canonicalizeRawInputs (and the frozen SpaceX hash) stay untouched. The
// numbers are still "what was observed", just recorded outside the canonical, same as midpoint_source.

const numOrNull = (x) => (x != null && Number.isFinite(Number(x)) ? Number(x) : null);

/**
 * Parse a gamma market leg's `clobTokenIds` (a JSON string OR an already-parsed array) into a
 * NON-EMPTY token-id array, or NULL when it's absent/empty/malformed. A leg with no clobTokenIds has
 * no order book — an untraded/placeholder rung Polymarket lists but that isn't tradeable yet (e.g.
 * the "hit (HIGH) $5,000" leg on the gold-touch market) — so it cannot be priced. Callers SKIP such a
 * leg (filter it out) instead of crashing on `ids[0]` (the old inline `JSON.parse(...) : m.clobTokenIds`
 * left `ids` undefined for a missing field → `ids[0]` → an unhandled TypeError → HTTP 500).
 */
export function parseClobTokenIds(m) {
  const raw = m?.clobTokenIds;
  if (raw == null) return null;
  try {
    const ids = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(ids) && ids.length > 0 ? ids : null;
  } catch {
    return null; // malformed JSON → treat as no token (skip the leg), never throw here
  }
}

/** Per-leg supplementary liquidity fields from a gamma market leg: windowed volume (24h / 7d) AND
 *  (Increment C) order-book depth `m.liquidity` (resting-order $ value; `liquidityClob` is the same
 *  number). All SUPPLEMENTARY — recorded outside raw_inputs, never hashed. */
function legWindowed(m) {
  return {
    volume_24hr: numOrNull(m.volume24hr),
    volume_1wk: numOrNull(m.volume1wk),
    book_depth: numOrNull(m.liquidity ?? m.liquidityClob), // Increment C: order-book depth ($)
  };
}

/**
 * Aggregate windowed + all-time volume across a market's legs into the supplementary liquidity
 * object. The event-level windowed volume EQUALS the sum of per-leg windowed volume (verified
 * against live gamma to the cent), so summing legs is the authoritative aggregate and is uniform
 * across every market type. `keyOf(leg)` (optional) maps a leg to its derived threshold for the
 * per-rung 24h map the ladder table reads. Returns null when NO windowed data is present on any
 * leg (e.g. SpaceX's frozen replay, whose captured legs predate this feature) — so the caller
 * OMITS derived.liquidity and the frozen parity block stays byte-identical.
 */
export function aggregateLiquidity(legs, keyOf = null) {
  if (!Array.isArray(legs) || legs.length === 0) return null;
  const has24 = legs.some((l) => l.volume_24hr != null);
  const has7 = legs.some((l) => l.volume_1wk != null);
  // Increment C: book depth is per-leg `m.liquidity`, NOT a sum (resting orders don't aggregate across
  // mutually-exclusive legs — a 128-leg event would over-count). Red-team F1: take the DOMINANT-outcome
  // leg's depth — the leg the headline rests on, proxied by the MOST-TRADED leg (highest all-time
  // volume; prob isn't available at aggregate time) — falling back to the max across legs only when the
  // leader leg has no book data. MAX-across-legs over-credited a market whose deepest book sat on an
  // obscure low-volume longshot, not the headline. Omit-when-absent: SpaceX's frozen replay / any
  // resolved market carry no liquidity field → book_depth null → the whole object omitted below.
  const withDepth = legs.filter((l) => l.book_depth != null);
  const hasDepth = withDepth.length > 0;
  if (!has24 && !has7 && !hasDepth) return null;
  const sum = (f) => legs.reduce((s, l) => s + (l[f] ?? 0), 0);
  const liq = {
    volume_24hr: has24 ? sum('volume_24hr') : null,
    volume_1wk: has7 ? sum('volume_1wk') : null,
    volume_all: legs.some((l) => l.volume != null) ? sum('volume') : null,
  };
  if (hasDepth) {
    const tradedness = (l) => l.volume ?? l.volume_24hr ?? 0; // most-traded ⇒ dominant-outcome proxy
    const leader = legs.reduce((best, l) => (tradedness(l) > tradedness(best) ? l : best), legs[0]);
    liq.book_depth = leader.book_depth != null
      ? leader.book_depth                                  // the headline leg's book
      : Math.max(...withDepth.map((l) => l.book_depth));   // fallback: deepest available book
  }
  if (keyOf && has24) {
    const by = {};
    for (const l of legs) {
      const k = keyOf(l);
      if (k != null && l.volume_24hr != null) by[k] = (by[k] ?? 0) + l.volume_24hr;
    }
    liq.by_threshold = by;
  }
  return liq;
}

async function fetchJson(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url} → ${res.status} ${res.statusText}`);
  return res.json();
}

export const gammaUrl = (slug) => `https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(slug)}`;

// ── shared midpoint resolution (Phase 1) — used by BOTH the ladder and binary
// fetchers so the fallback chain lives in one place. Pure of I/O except
// fetchLastTradePrice. priceLeg covers everything up to the last-trade tier;
// callers fetch last-trade only for the rungs/sides it marks `needsLastTrade`.
// ── SETTLED-LEG PRICING RULE (operator-approved 2026-07-16; see gotchas "CLOB midpoint
//    returns a SYNTHETIC 0.5"). A leg prices from the most-settled truth available, and a
//    dead book's midpoint is never truth:
//      1. SETTLED  (uma='resolved' + parseable settled price) → its own settled truth;
//      2. PENDING  (closed / not accepting, not yet resolved)  → last_trade, NEVER the
//         midpoint (the book is dead; a present midpoint over it is the documented lie);
//      3. OPEN     → midpoint only over a LIVE TWO-SIDED book, then the existing tiers.
//    "Dead book" pinned empirically: CLOB /prices returns SENTINELS for an empty side —
//    BUY=0 (no bid), SELL=1 (no ask) — and /midpoint then fabricates (0+1)/2 = 0.5
//    (Norway, world-cup-winner, 0×0 book). A sentinel side is ABSENT, not a quote; a
//    one-sided book must not be read as live. Every uncertain case degrades to an
//    OBSERVED datum (last_trade) or a loud skip — never to a synthetic quote.
export function priceLeg(resolution, mid, book) {
  if (resolution?.uma_resolution_status === 'resolved') {
    const settled = settledYesStr(resolution.outcomes, resolution.outcome_prices);
    if (settled != null) {
      return { best_bid: null, best_ask: null, midpoint: settled, midpoint_source: 'resolved_settlement' };
    }
    // resolved but unparseable settled price → treat as PENDING below (null-not-zero)
  }
  // strip CLOB's empty-side sentinels FIRST — they are absences, not quotes
  const rawBid = book.BUY != null ? String(book.BUY) : null;
  const rawAsk = book.SELL != null ? String(book.SELL) : null;
  const best_bid = rawBid != null && Number(rawBid) > 0 ? rawBid : null;
  const best_ask = rawAsk != null && Number(rawAsk) < 1 ? rawAsk : null;
  if (resolution && (resolution.closed === true || resolution.accepting_orders === false)) {
    return { best_bid, best_ask, needsLastTrade: true }; // PENDING: dead book → last real observation
  }
  if (mid != null && best_bid != null && best_ask != null) {
    return { best_bid, best_ask, midpoint: String(mid), midpoint_source: 'clob_midpoint' };
  }
  if (best_bid != null && best_ask != null) {
    return { best_bid, best_ask, midpoint: String((Number(best_bid) + Number(best_ask)) / 2), midpoint_source: 'bid_ask_mean' };
  }
  if (best_bid != null) return { best_bid, best_ask, midpoint: best_bid, midpoint_source: 'best_bid' };
  if (best_ask != null) return { best_bid, best_ask, midpoint: best_ask, midpoint_source: 'best_ask' };
  return { best_bid, best_ask, needsLastTrade: true }; // no midpoint, no book
}
// Exported for the witness-guard tests (test/last-trade-witness.test.js) — otherwise
// this stays the module's only caller-facing entry point for the last-trade tier.
//
// WITNESS PRINCIPLE: a CLOB scalar is an observation only when its structural witness
// is present — a two-sided book for a midpoint (see priceLeg above), a side for a
// trade. CLOB fabricates `{"price":"0.5","side":""}` for a never-traded token with no
// order book (see gotchas.md "CLOB /last-trade-price FABRICATES"); a REAL trade always
// carries side "buy"/"sell" — including genuine trades that land at exactly 0.5, so
// price can never be the discriminator, only side.
export async function fetchLastTradePrice(token) {
  let lt;
  try {
    lt = await fetchJson(lastTradeUrl(token));
  } catch {
    return null; // fetch error / no body: existing silent-null path, unchanged
  }
  if (!lt || lt.price == null) return null;
  const side = typeof lt.side === 'string' ? lt.side.toLowerCase() : '';
  if (side === 'buy' || side === 'sell') return String(lt.price);
  console.warn('[last-trade] fabricated (no witness)', JSON.stringify({ token, price: String(lt.price), side: String(lt.side ?? '') }));
  return null;
}

/**
 * Gamma event → ascending rung metadata. `config` (a MarketConfig) supplies the
 * event slug + threshold parser + label; omitted ⇒ legacy SpaceX behavior.
 * Captures resolution signals (closed / umaResolutionStatus / outcomes /
 * outcomePrices) in the side channel for the lifecycle classifier — NEVER in
 * raw_inputs, so the frozen hash recipe is untouched.
 */
export async function fetchMarketMeta(config = null) {
  const url = config ? gammaUrl(config.event_slug) : ENDPOINTS.gamma;
  const events = await fetchJson(url);
  if (!Array.isArray(events) || events.length === 0) {
    throw new Error('Gamma API returned no events');
  }
  const markets = events[0].markets;
  if (!Array.isArray(markets) || markets.length === 0) {
    throw new Error('Gamma event contained no markets');
  }
  // 1.17.0: a GENERIC ladder (config.threshold.parser === 'money') reads absolute dollars with parseMoney
  // ("$1B" = 1e9, "$500M" = 5e8) and stores each threshold as a mantissa in the ladder's own unit
  // (survivalUnitFromMarkets), like the bucket shape. Pinned configs (SpaceX) keep their parse_pattern (D2).
  const money = config?.threshold?.parser === 'money';
  const unitInfo = money ? survivalUnitFromMarkets(markets) : null;
  const re = money ? null : config ? thresholdRegExp(config) : THRESHOLD_RE;
  const labelOf = money
    ? (t) => `>${config.threshold.unit_prefix ?? '$'}${t}${unitInfo.unit}`
    : config ? (t) => labelGt(config, t) : (t) => `>$${t}T`;
  const parseT = (q) => {
    if (money) {
      const v = parseMoney(q)?.value;
      if (!Number.isFinite(v)) throw new Error(`Cannot parse threshold: ${q}`);
      return toUnit(v, unitInfo.divisor);
    }
    const match = q.match(re);
    if (!match) throw new Error(`Cannot parse threshold: ${q}`);
    return parseFloat(match[1]);
  };
  return markets
    .map((m) => {
      const threshold = parseT(m.question);
      const ids = parseClobTokenIds(m);
      if (!ids) return null; // untraded/placeholder rung (no order book) — skip, don't crash on ids[0]
      return {
        threshold,
        label: labelOf(threshold),
        ...(money ? { unit_suffix: unitInfo.unit } : {}), // meta only (never copied into raw_inputs)
        token_id: ids[0], // YES
        volume: m.volume != null ? Number(m.volume) : null,
        ...legWindowed(m), // windowed volume — supplementary, never hashed
        // Status + resolution signals — NOT part of raw_inputs / the hash.
        closed: m.closed === true,
        active: m.active !== false,
        accepting_orders: m.acceptingOrders !== false,
        uma_resolution_status: m.umaResolutionStatus ?? null,
        outcomes: m.outcomes ?? null,
        outcome_prices: m.outcomePrices ?? null,
      };
    })
    .filter(Boolean) // drop skipped (no-token) legs; SpaceX legs all have tokens → identity → byte-identical
    .sort((a, b) => a.threshold - b.threshold);
}

/**
 * Fetch a live snapshot with full provenance. Returns:
 *   { fetched_at, endpoints[], raw_inputs[], raw_sha256, markets[] }
 * where markets = [{ label, threshold, prob, volume }] (prob = midpoint) and
 * raw_inputs keeps the API's literal string values for midpoint/bid/ask.
 */
export async function fetchLiveSnapshot(config = null) {
  const fetchedAt = new Date().toISOString();
  const meta = await fetchMarketMeta(config);
  const tokenIds = meta.map((m) => m.token_id);

  // Batch midpoints (POST [{token_id}] → { id: "0.x" }).
  const midRaw = await fetchJson(ENDPOINTS.midpoints, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokenIds.map((t) => ({ token_id: t }))),
  });
  if (midRaw && midRaw.error) throw new Error(`CLOB midpoints: ${midRaw.error}`);

  // Batch best bid/ask (POST [{token_id,side}] → { id: {BUY, SELL} }).
  const priceBody = tokenIds.flatMap((t) => [
    { token_id: t, side: 'BUY' },
    { token_id: t, side: 'SELL' },
  ]);
  const priceRaw = await fetchJson(ENDPOINTS.prices, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(priceBody),
  });

  // Resolve a midpoint per rung with a documented fallback chain — an illiquid /
  // near-settled rung often has NO live midpoint AND an empty book (no bid/ask),
  // leaving only a last trade. Priority: clob_midpoint → bid_ask_mean → single side
  // → last_trade → skip (no usable price). raw_inputs records the RESOLVED midpoint
  // plus its `midpoint_source` (and `last_trade_price` when used) for honest
  // provenance; those extra fields are deliberately NOT in canonicalizeRawInputs, so
  // the hash recipe — and the frozen SpaceX hash — are untouched (the resolved
  // midpoint VALUE is what's hashed). Skipped rungs are excluded from raw_inputs AND
  // the ladder, and surfaced via midpoint_fallback → confidence. See gotchas.md.
  const resolved = meta.map((m) => ({ m, ...priceLeg(m, midRaw[m.token_id], priceRaw[m.token_id] || {}) }));

  // Fetch last-trade ONLY for the no-book rungs (small N) — never on the normal path.
  const needers = resolved.filter((r) => r.needsLastTrade);
  const lastTrades = await Promise.all(
    needers.map(async (r) => [r.m.token_id, await fetchLastTradePrice(r.m.token_id)])
  );
  const lastTradeBy = new Map(lastTrades);

  const skippedThresholds = [];
  const lastTradeThresholds = [];
  const raw_inputs = [];
  for (const r of resolved) {
    if (r.needsLastTrade) {
      const price = lastTradeBy.get(r.m.token_id);
      if (price == null) { skippedThresholds.push(r.m.threshold); continue; } // truly no price → skip rung
      lastTradeThresholds.push(r.m.threshold);
      raw_inputs.push({
        token_id: r.m.token_id, threshold: r.m.threshold, midpoint: price,
        best_bid: null, best_ask: null, volume: r.m.volume,
        midpoint_source: 'last_trade', last_trade_price: price,
      });
    } else {
      raw_inputs.push({
        token_id: r.m.token_id, threshold: r.m.threshold, midpoint: r.midpoint,
        best_bid: r.best_bid, best_ask: r.best_ask, volume: r.m.volume,
        midpoint_source: r.midpoint_source,
      });
    }
  }

  if (raw_inputs.length === 0) {
    throw new Error(`No usable price for any rung of ${config ? config.event_slug : EVENT_SLUG}`);
  }

  const labelByToken = new Map(meta.map((m) => [m.token_id, m.label]));
  const markets = raw_inputs.map((r) => ({
    label: labelByToken.get(r.token_id),
    threshold: r.threshold,
    prob: parseFloat(r.midpoint),
    volume: r.volume,
  }));

  // Fallback signal for confidence (empty/zero on the normal path → no effect, so
  // SpaceX's frozen confidence is unchanged).
  const midpoint_fallback = {
    lastTradeCount: lastTradeThresholds.length,
    lastTradeThresholds,
    skippedCount: skippedThresholds.length,
    skippedThresholds,
  };

  // Side channel for anomaly detection + lifecycle classification (closed /
  // inactive / not accepting orders / UMA resolution / settled outcome).
  // Deliberately excluded from raw_inputs so the provenance hash recipe is stable.
  const status = meta.map((m) => ({
    threshold: m.threshold,
    closed: m.closed,
    active: m.active,
    accepting_orders: m.accepting_orders,
    umaResolutionStatus: m.uma_resolution_status,
    outcomes: m.outcomes,
    outcomePrices: m.outcome_prices,
  }));

  // R8 (1.19.0): rungs priced from one side of the book are bounds (P <= ask, P >= bid), kept out of the PAVA fit by
  // buildSnapshotRecord. Supplementary: raw_inputs are unchanged (D2).
  const bound_only = raw_inputs.filter((r) => isBoundSource(r.midpoint_source))
    .map((r) => ({ threshold: r.threshold, label: labelByToken.get(r.token_id), bound: boundSide(r.midpoint_source), value: Number(r.midpoint) }));

  return {
    fetched_at: fetchedAt,
    endpoints: [config ? gammaUrl(config.event_slug) : ENDPOINTS.gamma, ENDPOINTS.midpoints, ENDPOINTS.prices],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    markets,
    status,
    midpoint_fallback,
    ...(bound_only.length ? { bound_only } : {}),
    // Windowed volume (Increment 1) — null on a frozen/price-only replay (legs lack the fields)
    // → derived.liquidity omitted → SpaceX parity byte-identical. by_threshold keyed by rung.
    liquidity: aggregateLiquidity(meta, (l) => l.threshold),
  };
}

// ── BINARY (single Yes/No) market support (Phase 2) ──────────────────────────
// A binary EVENT has exactly ONE market with outcomes ["Yes","No"]; a ladder event
// has many threshold legs. Detection MUST happen before any threshold parsing,
// because fetchMarketMeta throws "Cannot parse threshold" on a non-`$` leg question
// — so classifyMarketKind never parses; it classifies from the event shape only.

/** Pure classifier from an event's markets[]:
 *   'binary'      — one Yes/No leg;
 *   'ladder'      — multi-leg AND the first leg's question carries a numeric $threshold;
 *   'categorical' — multi-leg with non-numeric outcomes (Fed cuts, next Chancellor, …)
 *                   the threshold pipeline can't process. Returning this (instead of
 *                   letting fetchMarketMeta throw "Cannot parse threshold") keeps the raw
 *                   parser error off the UI — computeMarketRecord turns it into a friendly
 *                   "not supported" message. Binary detection (length === 1) is unaffected. */
export function kindFromMarkets(markets) {
  if (!Array.isArray(markets) || markets.length === 0) throw new Error('Gamma event contained no markets');
  if (markets.length === 1) return 'binary';
  return THRESHOLD_RE.test(markets[0]?.question ?? '') ? 'ladder' : 'categorical';
}

// A "(LOW)"/"(HIGH)" qualifier marks a directional TOUCH leg (P(price touches a level
// before expiry), not a settlement value). A "between X and Y" leg marks a bucket PMF
// (disjoint intervals). Neither is a survival curve, so both must route away from the
// ladder math (see MARKET-TYPES-PLAN.md).
const TOUCH_RE = /\((?:LOW|HIGH)\)/;
// Marker-less touch wording (gamma survey 2026-07-13, operator-approved rule): the crypto
// "what price will X hit" family words its legs "reach $N" (upside) / "dip to $N"
// (downside) with NO (HIGH)/(LOW) marker — 15 of 48 live multi-leg numeric events, all
// previously mis-shaped as survival. EXACTLY these two verb families; each must govern a
// money amount ($-adjacency: kills "reach the semifinals" / "launches reach space"), and
// classification additionally requires a ≥2-LEG QUORUM (kills one stray "hit $1m before
// GTA VI" leg flipping a categorical event — ladderShapeFromMarkets runs on EVERY
// multi-leg event). Bare "hit" is deliberately NOT a trigger: direction-ambiguous, and
// the live bare-hit events are same-level/multi-DEADLINE boards the touch math cannot
// express (see gotchas "deadline-ladder shape gap"). Do not add verbs not observed live.
const TOUCH_VERB_RE = /\b(?:reach|dip to)\s*\$\s*\d/i;
const BUCKET_RE = /\bbetween\b/i;

/** Finer shape of a MULTI-LEG event, classified from question text only (no CLOB):
 *   'directional_touch' — any leg is a "(LOW)/(HIGH) hit $X" touch market (WTI, Silver);
 *   'bucket_pmf'        — any leg is a "between $X and $Y" interval bucket (Bitcoin,
 *                         Anthropic IPO) — a PMF, possibly with one categorical leg;
 *   'survival'          — nested "above $X" legs that ARE a P(>X) curve (SpaceX);
 *   'categorical'       — multi-leg with no numeric $ threshold at all.
 * Detection order matters: touch and bucket are checked before survival because their
 * legs also contain a `$`. */
export function ladderShapeFromMarkets(markets) {
  if (!Array.isArray(markets) || markets.length === 0) throw new Error('Gamma event contained no markets');
  const questions = markets.map((m) => m?.question ?? '');
  if (questions.some((qn) => TOUCH_RE.test(qn))) return 'directional_touch';
  // verb-worded touch needs the QUORUM (≥2 legs, the pipeline's own usable-leg minimum) —
  // some() would let one stray leg reclassify a whole categorical/survival event
  if (questions.filter((qn) => TOUCH_VERB_RE.test(qn)).length >= 2) return 'directional_touch';
  // bucket needs the same ≥2 quorum as the touch-verb check above — one stray "between"
  // leg must not reclassify a whole board — and BOTH witnesses per leg: the "between"
  // wording marker AND a successful structural parse. Keyword alone is not a witness
  // (a categorical board can idly say "between" without meaning a $/% interval); parse
  // alone is a TRAP — parseBucketLeg's single-bound fallback parses ANY leg carrying a
  // money/percent amount ("hit $104" → {lo:104,hi:∞}), so a parse-only quorum would
  // swallow every survival ladder into bucket_pmf (see the widening-control test).
  if (questions.filter((qn) => BUCKET_RE.test(qn) && parseBucketLeg(qn) != null).length >= 2) return 'bucket_pmf';
  // 5.5 (operator-approved): survival requires EVERY leg to carry a $ threshold — the
  // observed separator (21/21 live + 5/5 stored genuine ladders are 100% $-legs). A MIXED
  // board (some-but-not-all $-legs, e.g. one stray "hit $1m" leg in a categorical event)
  // is 'unsupported': routing it to survival throws on the first unparseable leg, and
  // routing it to categorical would DE-VIG non-exclusive outcomes into a fabricated PMF
  // (core/categorical.js has no exclusivity beyond the 5.6 guard's text signals here).
  // Honest-and-blank beats confident-and-wrong.
  // 1.17.0: an all-$ board is a survival curve only when it IS one (survivalLadder); a board whose legs differ only
  // by date is a time ladder (deadline_cdf when proven, decided earlier by marketShapeFromEvent; else categorical,
  // shown raw); anything else (repeated or conjoined thresholds, ranges, mixed wording) has no honest model.
  if (questions.every((qn) => THRESHOLD_RE.test(qn))) {
    if (survivalLadder(questions)) return 'survival';
    if (dateOnlyLadder(questions)) return 'categorical';
    return 'unsupported';
  }
  if (questions.some((qn) => THRESHOLD_RE.test(qn))) return 'unsupported';
  return 'categorical';
}

// Comparator idioms are not conjunctions: "at or above/below" (the only and/or idiom on live all-$ boards, shape
// scan 2026-12-18), the edge classifier's own direction words "or more / less / higher / lower" (D29) and the
// bucket boards' "or above / below / greater". Do not add idioms that were not observed.
const COMPARATOR_OR_RE = /\bat or (?:above|below)\b|\bor (?:more|less|higher|lower|above|below|greater)\b/gi;
const CONJUNCTION_RE = /\b(?:and|or)\b/i;
const SPACED_SUFFIX_RE = /\$\s?\d[\d,.]*\s+[kmbt]\b/i;
/** True when a question joins two conditions with "and" / "or" ("X resigns and the cap is above $4T"). */
export const hasConjunction = (q) => CONJUNCTION_RE.test(String(q ?? '').replace(COMPARATOR_OR_RE, ' '));

/** A P(>X) curve: every leg has exactly ONE $ token, legs share one template once that token is masked
 *  (thresholdTemplate), the parsed absolute-dollar thresholds (parseMoney) are strictly distinct, and no leg joins
 *  two conditions. Pure, text-only. */
export function survivalLadder(questions) {
  if (!Array.isArray(questions) || questions.length < 2) return false;
  const t = questions.map(thresholdTemplate);
  if (t[0] == null || !t.every((x) => x === t[0])) return false;
  const vals = questions.map((q) => parseMoney(q)?.value);
  if (vals.some((v) => !Number.isFinite(v)) || new Set(vals).size !== vals.length) return false;
  // a spaced suffix ("$900 B") is masked by the template but not read by parseMoney: the key would be wrong (D29)
  if (questions.some((q) => SPACED_SUFFIX_RE.test(q))) return false;
  return !questions.some(hasConjunction);
}

/** Legs that differ ONLY by date tokens (money and every other word identical): a time ladder, not a $ curve. */
export function dateOnlyLadder(questions) {
  if (!Array.isArray(questions) || questions.length < 2) return false;
  const t = questions.map(dateMask);
  if (!t[0].includes('§') || !t.every((x) => x === t[0])) return false;
  return new Set(questions.map((q) => String(q).trim().toLowerCase())).size > 1;
}

/** Display scale of a generic survival ladder: deriveUnit over the absolute-dollar thresholds (parseMoney) of the
 *  legs that have an order book — the same legs fetchMarketMeta parses. */
export function survivalUnitFromMarkets(markets) {
  const vals = (markets ?? []).filter((m) => parseClobTokenIds(m)).map((m) => parseMoney(m?.question)?.value).filter(Number.isFinite);
  return deriveUnit(vals);
}

// mantissa in the ladder's unit, rounded to 12 significant digits (53.58 * 1e3 / 1e3 must stay 53.58)
const toUnit = (value, divisor) => Number((value / divisor).toPrecision(12));

/** 'binary' | 'ladder' | 'categorical'. One gamma GET, no threshold parsing. */
export async function classifyMarketKind(slug) {
  const events = await fetchJson(gammaUrl(slug));
  if (!Array.isArray(events) || events.length === 0) throw new Error('Gamma API returned no events');
  return kindFromMarkets(events[0].markets);
}

/** The FINE market shape used for compute routing (computeMarketRecord):
 *   'binary' | 'survival' | 'bucket_pmf' | 'directional_touch' | 'categorical'.
 *  kindFromMarkets/classifyMarketKind keep the coarse binary|ladder|categorical contract
 *  (binary gate + existing tests); this refines the 'ladder' bucket into the three real
 *  multi-leg structures so each routes to its own pipeline. */
export function marketShapeFromMarkets(markets) {
  if (!Array.isArray(markets) || markets.length === 0) throw new Error('Gamma event contained no markets');
  if (markets.length === 1) return 'binary';
  return ladderShapeFromMarkets(markets);
}

/** Fine shape from a slug. One gamma GET, no threshold parsing. */
export async function classifyMarketShape(slug) {
  return marketShapeFromMarkets((await fetchEvent(slug)).markets);
}

/** The FULL gamma event for a slug (/events?slug=, closed legs included) — the input contract of
 *  timing/proof.js. One gamma GET. */
export async function fetchEvent(slug) {
  const events = await fetchJson(gammaUrl(slug));
  if (!Array.isArray(events) || events.length === 0) throw new Error('Gamma API returned no events');
  return events[0];
}

/** Spec: a leg excluded for end_date_mismatch is logged loudly — one warn per excluded leg (the proof stays pure). */
function logEndDateMismatches(event, proof) {
  for (const nc of proof.not_comparable ?? []) {
    if (nc.reason !== 'end_date_mismatch') continue;
    const m = event.markets.find((x) => String(x.id) === String(nc.id));
    console.warn('[timing-leg] end_date_mismatch', JSON.stringify({
      ...(event.slug != null ? { slug: event.slug } : { eventId: event.id ?? null }),
      marketId: String(nc.id), question: m?.question ?? null, endDate: m?.endDate ?? null,
    }));
  }
}

/**
 * Compute routing from the whole gamma event: { shape, proof? }. A proven deadline ladder is tried FIRST,
 * before touch/bucket/survival/categorical; anything else gets exactly marketShapeFromMarkets(event.markets).
 *   priorProof — the Proof stored in the prior record (sticky): re-proven, not proven afresh — except (R13) when
 *                no stored curve leg is live any more and >= 2 live legs trade: then a fresh proof is adopted if one
 *                exists (one `[timing-proof] re-proved` warn), else the stored proof is kept. A cleared re-proof drops
 *                the board to its old route with one loud `[timing-proof] cleared` warn.
 * A proof that throws (a code bug in the safety assertion) is logged loudly and treated as not proven, so one
 * board can never break compute. The proof is routing evidence only: it never enters raw_inputs (D2).
 */
export function marketShapeFromEvent(event, priorProof = null, now = Date.now()) {
  const markets = event?.markets;
  if (Array.isArray(markets) && markets.length >= 2) {
    const slug = event.slug ?? null;
    try {
      let proof = null;
      if (priorProof) {
        const r = reproveLadder(event, priorProof, now);
        if (r.proof) {
          proof = r.proof;
          // R13: every live curve leg has closed but a new batch trades → try a fresh proof; keep the stored one if it fails
          const liveIds = liveLegIds(event);
          if (liveIds.size >= 2 && !proof.curve_legs.some((c) => liveIds.has(String(c.id)))) {
            const fresh = proveLadder(event, now);
            if (fresh) {
              console.warn('[timing-proof] re-proved', JSON.stringify({ slug, curve_legs: fresh.curve_legs.map((c) => c.id) }));
              proof = fresh;
            }
          }
        } else console.warn('[timing-proof] cleared', JSON.stringify({ slug, reason: r.cleared }));
      } else {
        proof = proveLadder(event, now);
      }
      if (proof) {
        logEndDateMismatches(event, proof);
        return { shape: 'deadline_cdf', proof };
      }
    } catch (err) {
      console.error('[timing-proof] error', JSON.stringify({ slug, error: err?.message ?? String(err) }));
    }
  }
  return { shape: marketShapeFromMarkets(markets) };
}

/** The single Yes/No market's metadata — NO threshold parsing (the binary question
 *  has none). Returns the YES/NO token ids + resolution signals + display fields. */
export async function fetchBinaryMeta(config = null) {
  const url = config ? gammaUrl(config.event_slug) : ENDPOINTS.gamma;
  const events = await fetchJson(url);
  if (!Array.isArray(events) || events.length === 0) throw new Error('Gamma API returned no events');
  const ev = events[0];
  const m = (ev.markets || [])[0];
  if (!m) throw new Error('Gamma binary event contained no market');
  const ids = parseClobTokenIds(m);
  if (!ids) {
    // A binary has ONE leg — a missing order book can't be skipped, so surface a clean 404-class
    // error (integer code → statusFor maps it to 404) instead of crashing on ids[0] (a 500).
    const e = new Error(`Binary market "${config?.event_slug ?? m.question}" has no tradeable order book`);
    e.code = 404;
    throw e;
  }
  return {
    title: ev.title ?? m.question ?? config?.event_slug,
    question: m.question,
    end_date: ev.endDate ?? null,
    yes_token: ids[0], // YES
    no_token: ids[1], // NO
    volume: m.volume != null ? Number(m.volume) : null,
    ...legWindowed(m), // windowed volume — supplementary, never hashed
    closed: m.closed === true,
    active: m.active !== false,
    accepting_orders: m.acceptingOrders !== false,
    uma_resolution_status: m.umaResolutionStatus ?? null,
    outcomes: m.outcomes ?? null,
    outcome_prices: m.outcomePrices ?? null,
  };
}

/** Gamma-only lifecycle signal for a binary market (no CLOB; threshold 1 = the single
 *  Yes/No leg). Mirrors fetchEventStatus's shape so classifyLifecycle is reusable. */
export async function fetchBinaryStatus(config = null) {
  const meta = await fetchBinaryMeta(config);
  return [{
    threshold: 1,
    closed: meta.closed,
    active: meta.active,
    accepting_orders: meta.accepting_orders,
    umaResolutionStatus: meta.uma_resolution_status,
    outcomes: meta.outcomes,
    outcomePrices: meta.outcome_prices,
  }];
}

/**
 * Live binary snapshot. probability = the RESOLVED YES midpoint (Phase-1 fallback
 * chain applies per token, incl. last_trade). raw_inputs carries BOTH sides using a
 * SYNTHETIC threshold as the canonical sort key (1=YES, 0=NO) so canonicalizeRawInputs
 * — and the hash recipe — are reused UNCHANGED (same recipe, binary content).
 */
export async function fetchBinarySnapshot(config = null) {
  const fetchedAt = new Date().toISOString();
  const meta = await fetchBinaryMeta(config);
  const tokens = [meta.yes_token, meta.no_token];

  const midRaw = await fetchJson(ENDPOINTS.midpoints, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.map((t) => ({ token_id: t }))),
  });
  if (midRaw && midRaw.error) throw new Error(`CLOB midpoints: ${midRaw.error}`);
  const priceRaw = await fetchJson(ENDPOINTS.prices, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.flatMap((t) => [{ token_id: t, side: 'BUY' }, { token_id: t, side: 'SELL' }])),
  });

  // threshold 1 = YES, 0 = NO — synthetic, only a stable canonical sort key.
  const sides = [
    { token: meta.yes_token, threshold: 1 },
    { token: meta.no_token, threshold: 0 },
  ].map((s) => ({ ...s, ...priceLeg(null, midRaw[s.token], priceRaw[s.token] || {}) }));

  const lastTradeThresholds = [];
  const skippedThresholds = [];
  const raw_inputs = [];
  for (const s of sides) {
    let { midpoint, midpoint_source, best_bid, best_ask } = s;
    let last_trade_price;
    if (s.needsLastTrade) {
      midpoint = await fetchLastTradePrice(s.token);
      if (midpoint == null) { skippedThresholds.push(s.threshold); continue; }
      midpoint_source = 'last_trade';
      last_trade_price = midpoint;
      lastTradeThresholds.push(s.threshold);
    }
    raw_inputs.push({
      token_id: s.token, threshold: s.threshold, midpoint,
      best_bid: best_bid ?? null, best_ask: best_ask ?? null, volume: meta.volume,
      midpoint_source, ...(last_trade_price != null ? { last_trade_price } : {}),
    });
  }

  const yes = raw_inputs.find((r) => r.threshold === 1);
  if (!yes) throw new Error(`No usable YES price for binary market ${config ? config.event_slug : meta.question}`);
  const no = raw_inputs.find((r) => r.threshold === 0);

  return {
    fetched_at: fetchedAt,
    endpoints: [config ? gammaUrl(config.event_slug) : ENDPOINTS.gamma, ENDPOINTS.midpoints, ENDPOINTS.prices],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    probability: parseFloat(yes.midpoint),
    probability_no: no ? parseFloat(no.midpoint) : null,
    total_volume: meta.volume ?? 0,
    liquidity: aggregateLiquidity([{ volume: meta.volume, volume_24hr: meta.volume_24hr, volume_1wk: meta.volume_1wk, book_depth: meta.book_depth }]),
    title: meta.title,
    end_date: meta.end_date,
    yes_best_bid: yes.best_bid,
    yes_best_ask: yes.best_ask,
    status: [{
      threshold: 1, closed: meta.closed, active: meta.active, accepting_orders: meta.accepting_orders,
      umaResolutionStatus: meta.uma_resolution_status, outcomes: meta.outcomes, outcomePrices: meta.outcome_prices,
    }],
    midpoint_fallback: {
      lastTradeCount: lastTradeThresholds.length, lastTradeThresholds,
      skippedCount: skippedThresholds.length, skippedThresholds,
    },
  };
}

// ── BUCKET-PMF (interval) market support ─────────────────────────────────────
// A bucket event prices DISJOINT value intervals ("between $X and $Y", "less than $X",
// "$Y or greater") whose YES prices form a PMF — NOT a survival ladder. We parse each leg
// to an interval (core/bucket.parseBucketLeg, dropping any non-$ categorical leg such as
// "Will X not IPO …"), de-vig the PMF to sum to 1, then DERIVE the survival curve P(>X) so
// the existing ladder math/record/detail all apply. Thresholds are stored as mantissas in
// the ladder's own derived unit (core/money.deriveUnit), exactly like SpaceX stores "1.8"
// for $1.8T — so labels/median/mean read in the market's denomination, fixing Bugs 1/2/4.

/** Gamma event → { title, end_date, unit, legs[] } where each leg is a parseable bucket
 *  (lo/hi absolute $, YES token, volume, resolution signals). Non-$ legs are excluded. */
export async function fetchBucketMeta(config) {
  const events = await fetchJson(gammaUrl(config.event_slug));
  if (!Array.isArray(events) || events.length === 0) throw new Error('Gamma API returned no events');
  const ev = events[0];
  const all = Array.isArray(ev.markets) ? ev.markets : [];
  const legLabel = (m) => (m.groupItemTitle != null && String(m.groupItemTitle).trim()) || m.question;
  // 1.18.0: a non-bucket leg with a book ("not X", "any other outcome") is kept aside — the mass guard prices it
  // (core/bucket-guard.js); it never enters the PMF or raw_inputs.
  const excluded = all.filter((m) => !parseBucketLeg(m.question) && parseClobTokenIds(m)).map((m) => ({
    label: legLabel(m), token_id: parseClobTokenIds(m)[0],
    closed: m.closed === true, active: m.active !== false, accepting_orders: m.acceptingOrders !== false,
    uma_resolution_status: m.umaResolutionStatus ?? null, outcomes: m.outcomes ?? null, outcome_prices: m.outcomePrices ?? null,
  }));
  const legs = all.map((m) => {
    const interval = parseBucketLeg(m.question);
    if (!interval) return null; // categorical leg (no $ amount) — excluded from the PMF
    const ids = parseClobTokenIds(m);
    if (!ids) return null; // untraded/placeholder rung (no order book) — skip, don't crash on ids[0]
    return {
      lo: interval.lo, hi: interval.hi, unit: interval.unit, token_id: ids[0], label: legLabel(m),
      volume: m.volume != null ? Number(m.volume) : null,
      ...legWindowed(m), // windowed volume — supplementary, never hashed
      closed: m.closed === true, active: m.active !== false, accepting_orders: m.acceptingOrders !== false,
      uma_resolution_status: m.umaResolutionStatus ?? null, outcomes: m.outcomes ?? null, outcome_prices: m.outcomePrices ?? null,
    };
  }).filter(Boolean).sort((a, b) => a.lo - b.lo);
  if (legs.length < 2) throw new Error(`Bucket event ${config.event_slug} has <2 parseable buckets`);
  // Percentage-denominated buckets (UK GDP growth) bypass the dollar T/B/M/K scale — the mantissa IS
  // the percent (divisor 1, prefix ''); T/B/M/K don't apply to percentages.
  const isPercent = legs.some((l) => l.unit === '%');
  const absVals = legs.flatMap((l) => [l.lo, l.hi]).filter((v) => Number.isFinite(v) && v > 0);
  const unitInfo = isPercent ? { unit: '%', divisor: 1 } : deriveUnit(absVals);
  return { title: ev.title ?? config.event_slug, end_date: ev.endDate ?? null, unitInfo, excludedCount: all.length - legs.length, legs, excluded };
}

/** Gamma-only lifecycle signal for a bucket market (no CLOB; threshold = bucket index). */
export async function fetchBucketStatus(config) {
  const meta = await fetchBucketMeta(config);
  return meta.legs.map((l, i) => ({
    threshold: i, closed: l.closed, active: l.active, accepting_orders: l.accepting_orders,
    umaResolutionStatus: l.uma_resolution_status, outcomes: l.outcomes, outcomePrices: l.outcome_prices,
  }));
}

/**
 * Live bucket-PMF snapshot. Resolves each bucket's YES midpoint (Phase-1 fallback chain),
 * de-vigs the PMF, derives the survival ladder + PMF mean. raw_inputs carry the OBSERVED
 * per-bucket midpoint (threshold = bucket lower bound in mantissa units) — same hash recipe
 * (canonicalizeRawInputs unchanged); only the content differs. Returns a fetchLiveSnapshot-
 * shaped object (markets = derived survival rungs) plus { unit, pmf_mean, total_volume, … }.
 */
export async function fetchBucketPmfSnapshot(config) {
  const fetchedAt = new Date().toISOString();
  const meta = await fetchBucketMeta(config);
  const { divisor, unit } = meta.unitInfo;
  const prefix = unit === '%' ? '' : '$'; // percent labels read "2%"; dollar labels read "$1.8T"
  const excludedLegs = meta.excluded ?? [];
  const tokens = [...meta.legs.map((l) => l.token_id), ...excludedLegs.map((l) => l.token_id)];

  // An open-bottom bucket (percent "below 0%") has lo = -Infinity, which can't be a finite hash key.
  // Give it a synthetic FLOOR one median-bucket-width below the lowest finite lower bound (mirroring
  // dollars' natural 0 floor), so its raw_input threshold is finite, unique, sorts first, and
  // canonicalizes cleanly. Only ever fires for an open-bottom bucket → dollar markets are unaffected.
  const finiteLos = meta.legs.map((l) => l.lo).filter(Number.isFinite);
  const minFiniteLo = finiteLos.length ? Math.min(...finiteLos) : 0;
  const finiteWidths = meta.legs.filter((l) => Number.isFinite(l.lo) && Number.isFinite(l.hi)).map((l) => l.hi - l.lo).sort((a, b) => a - b);
  const medianWidth = finiteWidths.length ? finiteWidths[Math.floor(finiteWidths.length / 2)] : 1;
  const syntheticFloor = minFiniteLo - medianWidth;
  const loKey = (lo) => (Number.isFinite(lo) ? lo : syntheticFloor) / divisor;

  const midRaw = await fetchJson(ENDPOINTS.midpoints, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.map((t) => ({ token_id: t }))),
  });
  if (midRaw && midRaw.error) throw new Error(`CLOB midpoints: ${midRaw.error}`);
  const priceRaw = await fetchJson(ENDPOINTS.prices, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.flatMap((t) => [{ token_id: t, side: 'BUY' }, { token_id: t, side: 'SELL' }])),
  });

  // Resolve each bucket's YES price with the shared fallback chain (last-trade for a dead book).
  const resolved = meta.legs.map((l) => ({ l, ...priceLeg(l, midRaw[l.token_id], priceRaw[l.token_id] || {}) }));
  const needers = resolved.filter((r) => r.needsLastTrade);
  const lastTradeBy = new Map(await Promise.all(needers.map(async (r) => [r.l.token_id, await fetchLastTradePrice(r.l.token_id)])));

  const lastTradeThresholds = [];
  const skippedThresholds = [];
  const priced = []; // { l, prob (number), midpoint (string), best_bid, best_ask }
  for (const r of resolved) {
    let midpoint = r.midpoint, source = r.midpoint_source, best_bid = r.best_bid ?? null, best_ask = r.best_ask ?? null;
    if (r.needsLastTrade) {
      midpoint = lastTradeBy.get(r.l.token_id);
      if (midpoint == null) { skippedThresholds.push(loKey(r.l.lo)); continue; }
      source = 'last_trade'; lastTradeThresholds.push(loKey(r.l.lo));
    }
    priced.push({ l: r.l, prob: parseFloat(midpoint), midpoint, source, best_bid, best_ask });
  }
  if (priced.length < 2) throw new Error(`No usable prices for bucket event ${config.event_slug}`);

  // 1.18.0 mass guard (core/bucket-guard.js), BEFORE any normalization: the excluded legs' observed prices (same
  // priceLeg chain; supplementary, never in raw_inputs) and the raw bucket mass decide whether a distribution exists.
  const excludedResolved = excludedLegs.map((l) => ({ l, ...priceLeg(l, midRaw[l.token_id], priceRaw[l.token_id] || {}) }));
  const exNeeders = excludedResolved.filter((r) => r.needsLastTrade);
  const exLast = new Map(await Promise.all(exNeeders.map(async (r) => [r.l.token_id, await fetchLastTradePrice(r.l.token_id)])));
  const excludedPriced = excludedResolved.map((r) => {
    const mid = r.needsLastTrade ? exLast.get(r.l.token_id) : r.midpoint;
    return mid == null ? null : { label: r.l.label, prob: parseFloat(mid), source: r.needsLastTrade ? 'last_trade' : r.midpoint_source };
  }).filter(Boolean);
  let guard = assessBucketMass(priced.map((p) => ({ prob: p.prob, source: p.source })), excludedPriced);
  // Legs at the minimum tick or priced from one side of the book carry no shape weight (their raw price stays in
  // raw_inputs and buckets_raw).
  const weightless = priced.map((p) => weightlessReason({ prob: p.prob, source: p.source }));
  const weightedSum = priced.reduce((s, p, i) => s + (weightless[i] == null && Number.isFinite(p.prob) ? p.prob : 0), 0);
  if (!guard?.raw_only && !(weightedSum > 0)) {
    guard = { ...(guard ?? { bucket_mass: Number(priced.reduce((s, p) => s + (Number.isFinite(p.prob) ? p.prob : 0), 0).toFixed(4)) }),
      verdict: 'shape_uninformative', raw_only: true, reason: 'bucket_shape_uninformative' };
  }

  // De-vig: normalize the weighted PMF mass to sum to 1 (overround removed). The OBSERVED
  // midpoint stays in raw_inputs (provenance); the normalized prob feeds the derived curve.
  const norm = weightedSum > 0 ? weightedSum : 1;

  const raw_inputs = priced.map((p) => ({
    token_id: p.l.token_id, threshold: loKey(p.l.lo), midpoint: p.midpoint,
    best_bid: p.best_bid, best_ask: p.best_ask, volume: p.l.volume,
    ...(p.source === 'last_trade' ? { midpoint_source: 'last_trade', last_trade_price: p.midpoint } : { midpoint_source: p.source }),
  }));

  // PMF in mantissa units → derived survival ladder + PMF mean.
  const pmfLegs = priced.map((p, i) => ({ lo: loKey(p.l.lo), hi: Number.isFinite(p.l.hi) ? p.l.hi / divisor : Infinity, prob: weightless[i] == null ? p.prob / norm : 0 }));
  const { markets: survival, mean: pmfMean } = buildPmfLadder(pmfLegs);

  // Per-boundary volume = the bucket starting at that boundary (for the liquidity signal).
  const volByLo = new Map(priced.map((p) => [loKey(p.l.lo), p.l.volume ?? 0]));
  const markets = survival.map((m) => ({
    // P(>X) <= 1: re-summing the normalized mass can land 1 ulp above 1 (seen live once a weightless leg drops out)
    label: `>${prefix}${m.threshold}${unit}`, threshold: m.threshold, prob: Math.min(1, m.prob), volume: volByLo.get(m.threshold) ?? 0,
  }));

  const status = meta.legs.map((l, i) => ({
    threshold: i, closed: l.closed, active: l.active, accepting_orders: l.accepting_orders,
    umaResolutionStatus: l.uma_resolution_status, outcomes: l.outcomes, outcomePrices: l.outcome_prices,
  }));

  return {
    fetched_at: fetchedAt,
    endpoints: [gammaUrl(config.event_slug), ENDPOINTS.midpoints, ENDPOINTS.prices],
    raw_inputs, raw_sha256: hashRawInputs(raw_inputs), markets, status,
    midpoint_fallback: { lastTradeCount: lastTradeThresholds.length, lastTradeThresholds, skippedCount: skippedThresholds.length, skippedThresholds },
    unit, pmf_mean: pmfMean, total_volume: priced.reduce((s, p) => s + (p.l.volume ?? 0), 0),
    // 1.18.0 (supplementary, never hashed): the mass guard verdict (null for an ordinary board), the bucket legs
    // given no shape weight, and every bucket's raw price with its label (what a raw-only record shows).
    bucket_guard: guard,
    weightless_buckets: priced.flatMap((p, i) => (weightless[i] ? [{ label: p.l.label, threshold: loKey(p.l.lo), reason: weightless[i] }] : [])),
    buckets_raw: priced.map((p) => ({
      label: p.l.label, lo: Number.isFinite(p.l.lo) ? p.l.lo / divisor : null, hi: Number.isFinite(p.l.hi) ? p.l.hi / divisor : null,
      raw_probability: p.prob, midpoint_source: p.source,
    })),
    liquidity: aggregateLiquidity(meta.legs, (l) => loKey(l.lo)), // by_threshold keyed by derived rung
    title: meta.title, end_date: meta.end_date, excluded_count: meta.excludedCount,
  };
}

// ── DIRECTIONAL-TOUCH market support ─────────────────────────────────────────
// WTI/Silver "(LOW)/(HIGH) hit $X" markets price P(price touches a level before expiry),
// NOT a settlement value. There is no survival curve / implied median. We parse HIGH legs
// (P touch ≥ X) and LOW legs (P touch ≤ X) as SEPARATE series and derive the implied range
// from their 50% crossovers (core/touch.js). raw_inputs use a SIGNED synthetic threshold
// (+level for HIGH, −level for LOW, mantissa units) so canonicalizeRawInputs stays UNCHANGED
// and deterministic (mirrors binary's 1=YES/0=NO trick). See MARKET-TYPES-PLAN.md.

/** Dedup same-(side, level) touch legs to the CURRENT board. A touch leg settles Yes EARLY the
 *  moment it touches (closedTime = the touch date), and Polymarket re-lists a FRESH strike at the
 *  same level measuring from its re-listing — so one gamma event can carry duplicate strikes with
 *  CONTRADICTORY settlements (observed live on si-hit-jun-2026: "hit (HIGH) $110" both Yes-in-January
 *  and No-at-window-end). Ingesting both yields a self-contradictory record, so keep the leg that IS
 *  the current board: a still-tradeable leg wins; among closed legs the latest closedTime wins (it
 *  observed the most recent window — what Polymarket's own UI reports as the market's final state). */
export function dedupTouchLegs(legs) {
  const byStrike = new Map();
  for (const leg of legs) {
    const key = `${leg.side}:${leg.level}`;
    const prev = byStrike.get(key);
    if (!prev) { byStrike.set(key, leg); continue; }
    const prevOpen = !prev.closed && prev.accepting_orders;
    const legOpen = !leg.closed && leg.accepting_orders;
    if (prevOpen !== legOpen) { if (legOpen) byStrike.set(key, leg); continue; }
    const prevT = prev.closed_time ? Date.parse(prev.closed_time) : -Infinity;
    const legT = leg.closed_time ? Date.parse(leg.closed_time) : -Infinity;
    if (legT >= prevT) byStrike.set(key, leg); // ties → later gamma order
  }
  return [...byStrike.values()];
}

/** Gamma event → { title, end_date, unitInfo, legs[] } of parseable touch legs. */
export async function fetchTouchMeta(config) {
  const events = await fetchJson(gammaUrl(config.event_slug));
  if (!Array.isArray(events) || events.length === 0) throw new Error('Gamma API returned no events');
  const ev = events[0];
  const all = Array.isArray(ev.markets) ? ev.markets : [];
  const legs = dedupTouchLegs(all.map((m) => {
    const t = parseTouchLeg(m.question);
    if (!t) {
      // SILENT-LEG-DROP GUARD (operator mandate, 2026-07-13): on a touch-classified
      // event, a $-BEARING leg we cannot side means the wild wording has drifted past
      // the taxonomy (marker + reach/dip) — serving the remaining legs would present a
      // silently-truncated board as if it were whole: a wrong number, confidently shown.
      // LOUD (verbatim leg text, greppable prefix), but a warn not a throw: one drifted
      // stray must not take down the whole event's serve. Money-less legs (categorical
      // strays, unpriced strikes) keep today's quiet skip — those are legitimate.
      if (THRESHOLD_RE.test(m?.question ?? '')) {
        console.warn(`[touch-meta] UNSIDEABLE $-bearing leg on ${config.event_slug} — wording drift past the touch taxonomy? Verbatim: "${m.question}"`);
      }
      return null;
    }
    const ids = parseClobTokenIds(m);
    if (!ids) return null; // untraded/placeholder rung (e.g. gold "hit (HIGH) $5,000") — skip, don't crash
    return {
      side: t.side, level: t.level, token_id: ids[0],
      volume: m.volume != null ? Number(m.volume) : null,
      ...legWindowed(m), // windowed volume — supplementary, never hashed
      closed: m.closed === true, active: m.active !== false, accepting_orders: m.acceptingOrders !== false,
      closed_time: m.closedTime ?? null, // early-settled strikes carry their touch date here
      uma_resolution_status: m.umaResolutionStatus ?? null, outcomes: m.outcomes ?? null, outcome_prices: m.outcomePrices ?? null,
    };
  }).filter(Boolean));
  if (legs.length < 2) throw new Error(`Touch event ${config.event_slug} has <2 parseable legs`);
  return { title: ev.title ?? config.event_slug, end_date: ev.endDate ?? null, unitInfo: deriveUnit(legs.map((l) => l.level)), legs };
}

/** Gamma-only lifecycle signal for a touch market (no CLOB; threshold = leg index). */
export async function fetchTouchStatus(config) {
  const meta = await fetchTouchMeta(config);
  return meta.legs.map((l, i) => ({
    threshold: i, closed: l.closed, active: l.active, accepting_orders: l.accepting_orders,
    umaResolutionStatus: l.uma_resolution_status, outcomes: l.outcomes, outcomePrices: l.outcome_prices,
  }));
}

/**
 * Live directional-touch snapshot. Resolves each leg's YES (touch) midpoint, splits into
 * HIGH/LOW series (levels in the ladder's derived mantissa unit), and derives the implied
 * range from the 50% crossovers. raw_inputs use signed synthetic thresholds for a stable hash.
 */
export async function fetchTouchSnapshot(config) {
  const fetchedAt = new Date().toISOString();
  const meta = await fetchTouchMeta(config);
  const { divisor, unit } = meta.unitInfo;
  const tokens = meta.legs.map((l) => l.token_id);

  const midRaw = await fetchJson(ENDPOINTS.midpoints, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.map((t) => ({ token_id: t }))),
  });
  if (midRaw && midRaw.error) throw new Error(`CLOB midpoints: ${midRaw.error}`);
  const priceRaw = await fetchJson(ENDPOINTS.prices, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.flatMap((t) => [{ token_id: t, side: 'BUY' }, { token_id: t, side: 'SELL' }])),
  });

  const resolved = meta.legs.map((l) => ({ l, ...priceLeg(l, midRaw[l.token_id], priceRaw[l.token_id] || {}) }));
  const needers = resolved.filter((r) => r.needsLastTrade);
  const lastTradeBy = new Map(await Promise.all(needers.map(async (r) => [r.l.token_id, await fetchLastTradePrice(r.l.token_id)])));

  const lastTradeThresholds = [];
  const skippedThresholds = [];
  const raw_inputs = [];
  const high = [];
  const low = [];
  for (const r of resolved) {
    let midpoint = r.midpoint, source = r.midpoint_source, best_bid = r.best_bid ?? null, best_ask = r.best_ask ?? null;
    const lvl = r.l.level / divisor; // mantissa level
    const signed = (r.l.side === 'HIGH' ? 1 : -1) * lvl; // unique signed key for the hash
    if (r.needsLastTrade) {
      midpoint = lastTradeBy.get(r.l.token_id);
      if (midpoint == null) { skippedThresholds.push(signed); continue; }
      source = 'last_trade'; lastTradeThresholds.push(signed);
    }
    raw_inputs.push({
      token_id: r.l.token_id, threshold: signed, midpoint, best_bid, best_ask, volume: r.l.volume,
      ...(source === 'last_trade' ? { midpoint_source: 'last_trade', last_trade_price: midpoint } : { midpoint_source: source }),
    });
    (r.l.side === 'HIGH' ? high : low).push({ level: lvl, prob: parseFloat(midpoint), volume: r.l.volume ?? 0 });
  }
  if (high.length + low.length < 2) throw new Error(`No usable prices for touch event ${config.event_slug}`);
  high.sort((a, b) => a.level - b.level);
  low.sort((a, b) => a.level - b.level);

  return {
    fetched_at: fetchedAt,
    endpoints: [gammaUrl(config.event_slug), ENDPOINTS.midpoints, ENDPOINTS.prices],
    raw_inputs, raw_sha256: hashRawInputs(raw_inputs),
    high_series: high, low_series: low, implied_range: impliedRange(high, low),
    unit, total_volume: meta.legs.reduce((s, l) => s + (l.volume ?? 0), 0),
    liquidity: aggregateLiquidity(meta.legs),
    status: meta.legs.map((l, i) => ({
      threshold: i, closed: l.closed, active: l.active, accepting_orders: l.accepting_orders,
      umaResolutionStatus: l.uma_resolution_status, outcomes: l.outcomes, outcomePrices: l.outcome_prices,
    })),
    midpoint_fallback: { lastTradeCount: lastTradeThresholds.length, lastTradeThresholds, skippedCount: skippedThresholds.length, skippedThresholds },
    title: meta.title, end_date: meta.end_date,
    yes_best_bid: null, yes_best_ask: null,
  };
}

// ── CATEGORICAL (named-outcome) market support ───────────────────────────────
// A categorical event ("How many Fed rate cuts in 2026?", "Next Chancellor") is N
// mutually-exclusive Yes/No legs whose YES midpoints form a PMF over NAMED outcomes —
// no numeric ordering, no CDF (forcing a threshold parse here is exactly what the 422 gate
// avoided). We resolve each leg's YES midpoint (Phase-1 fallback chain), keep the OBSERVED
// midpoints in raw_inputs (threshold = leg index, a stable canonical sort key — same hash
// recipe), and hand the leg distribution to core/categorical for de-vig + entropy + dominant.

/** Gamma event → { title, end_date, legs[] } where each leg = a named outcome (label from
 *  groupItemTitle, else the question) with its YES token + resolution signals. */
export async function fetchCategoricalMeta(config) {
  const events = await fetchJson(gammaUrl(config.event_slug));
  if (!Array.isArray(events) || events.length === 0) throw new Error('Gamma API returned no events');
  const ev = events[0];
  const all = Array.isArray(ev.markets) ? ev.markets : [];
  if (all.length < 2) throw new Error(`Categorical event ${config.event_slug} has <2 outcomes`);
  const legs = all.map(categoricalLeg).filter(Boolean);
  return { title: ev.title ?? config.event_slug, end_date: ev.endDate ?? null, legs };
}

/** One gamma market → a categorical leg (YES token + resolution signals), or null when it has no order book. */
function categoricalLeg(m) {
  const ids = parseClobTokenIds(m);
  if (!ids) return null; // untraded/placeholder outcome (no order book) — skip, don't crash on ids[0]
  return {
    label: (m.groupItemTitle != null && String(m.groupItemTitle).trim()) || m.question,
    // question + per-leg endDate feed the EXCLUSIVITY assessment (core/categorical.js
    // assessExclusivity — 5.6 guard). SUPPLEMENTARY: never in raw_inputs, never hashed.
    question: m.question ?? null,
    leg_end_date: m.endDate ?? null,
    token_id: ids[0], // YES
    volume: m.volume != null ? Number(m.volume) : null,
    ...legWindowed(m), // windowed volume — supplementary, never hashed
    closed: m.closed === true, active: m.active !== false, accepting_orders: m.acceptingOrders !== false,
    uma_resolution_status: m.umaResolutionStatus ?? null, outcomes: m.outcomes ?? null, outcome_prices: m.outcomePrices ?? null,
  };
}

/** Gamma-only lifecycle signal for a categorical market (no CLOB; threshold = leg index). */
export async function fetchCategoricalStatus(config) {
  const meta = await fetchCategoricalMeta(config);
  return meta.legs.map((l, i) => ({
    threshold: i, closed: l.closed, active: l.active, accepting_orders: l.accepting_orders,
    umaResolutionStatus: l.uma_resolution_status, outcomes: l.outcomes, outcomePrices: l.outcome_prices,
  }));
}

/**
 * Live categorical snapshot. Resolves each outcome's YES midpoint (Phase-1 fallback chain,
 * incl. last_trade), keeping the OBSERVED midpoint in raw_inputs (threshold = leg index) so
 * canonicalizeRawInputs — and the hash recipe — are reused UNCHANGED. De-vig/entropy happen
 * downstream in core/categorical (the RAW midpoints are never normalized into raw_inputs).
 */
export async function fetchCategoricalSnapshot(config) {
  const fetchedAt = new Date().toISOString();
  const meta = await fetchCategoricalMeta(config);
  return priceCategoricalMeta(meta, config.event_slug, fetchedAt);
}

/** The pricing half of fetchCategoricalSnapshot (CLOB only): meta legs → the snapshot shape.
 *  minOutcomes: fewest priced outcomes before it throws (categorical needs 2; a deadline ladder keeps 1). */
async function priceCategoricalMeta(meta, slug, fetchedAt, minOutcomes = 2) {
  const config = { event_slug: slug };
  const tokens = meta.legs.map((l) => l.token_id);

  const midRaw = await fetchJson(ENDPOINTS.midpoints, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.map((t) => ({ token_id: t }))),
  });
  if (midRaw && midRaw.error) throw new Error(`CLOB midpoints: ${midRaw.error}`);
  const priceRaw = await fetchJson(ENDPOINTS.prices, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.flatMap((t) => [{ token_id: t, side: 'BUY' }, { token_id: t, side: 'SELL' }])),
  });

  const resolved = meta.legs.map((l) => ({ l, ...priceLeg(l, midRaw[l.token_id], priceRaw[l.token_id] || {}) }));
  const needers = resolved.filter((r) => r.needsLastTrade);
  const lastTradeBy = new Map(await Promise.all(needers.map(async (r) => [r.l.token_id, await fetchLastTradePrice(r.l.token_id)])));

  const lastTradeThresholds = [];
  const skippedThresholds = [];
  const raw_inputs = [];
  const outcomes = [];
  resolved.forEach((r, i) => {
    let midpoint = r.midpoint, source = r.midpoint_source, best_bid = r.best_bid ?? null, best_ask = r.best_ask ?? null;
    let last_trade_price;
    if (r.needsLastTrade) {
      midpoint = lastTradeBy.get(r.l.token_id);
      if (midpoint == null) { skippedThresholds.push(i); return; }
      source = 'last_trade'; last_trade_price = midpoint; lastTradeThresholds.push(i);
    }
    raw_inputs.push({
      token_id: r.l.token_id, threshold: i, midpoint, best_bid, best_ask, volume: r.l.volume,
      midpoint_source: source, ...(last_trade_price != null ? { last_trade_price } : {}),
    });
    outcomes.push({ label: r.l.label, prob: parseFloat(midpoint), volume: r.l.volume, midpoint_source: source, best_bid, best_ask,
      question: r.l.question ?? null, leg_end_date: r.l.leg_end_date ?? null }); // 5.6 guard inputs (supplementary)
  });
  if (outcomes.length < minOutcomes) throw new Error(`No usable prices for categorical event ${config.event_slug}`);

  return {
    fetched_at: fetchedAt,
    endpoints: [gammaUrl(config.event_slug), ENDPOINTS.midpoints, ENDPOINTS.prices],
    raw_inputs,
    raw_sha256: hashRawInputs(raw_inputs),
    outcomes,
    total_volume: meta.legs.reduce((s, l) => s + (l.volume ?? 0), 0),
    liquidity: aggregateLiquidity(meta.legs),
    title: meta.title,
    end_date: meta.end_date,
    status: meta.legs.map((l, i) => ({
      threshold: i, closed: l.closed, active: l.active, accepting_orders: l.accepting_orders,
      umaResolutionStatus: l.uma_resolution_status, outcomes: l.outcomes, outcomePrices: l.outcome_prices,
    })),
    midpoint_fallback: {
      lastTradeCount: lastTradeThresholds.length, lastTradeThresholds,
      skippedCount: skippedThresholds.length, skippedThresholds,
    },
  };
}

// ── DEADLINE LADDER (deadline_cdf) ───────────────────────────────────────────────────────────
// Same legs, same priceLeg chain and raw_inputs recipe as categorical (D2, D4–D6); only the legs the proof
// names (curve + not_comparable) are priced. Each outcome also carries supplementary market_id and settled
// (R10) — never copied into raw_inputs.

/** Pure: the full gamma event + its Proof → { title, end_date, legs (proof legs, each with market_id), all_legs,
 *  leg_labels, proof }. all_legs = every event leg with an order book (the lifecycle classifier's input, as
 *  categorical). leg_labels = market id → label (groupItemTitle, else question) for every proof leg in the event,
 *  priced or not, so an unpriced curve leg is labelled like the others. */
export function deadlineCdfMetaFromEvent(event, proof) {
  const markets = Array.isArray(event?.markets) ? event.markets : [];
  const ids = new Set([...proof.curve_legs.map((c) => String(c.id)), ...(proof.not_comparable ?? []).map((n) => String(n.id))]);
  const legOf = (m) => { const l = categoricalLeg(m); return l && { ...l, market_id: String(m.id) }; };
  return {
    title: event?.title ?? event?.slug ?? null,
    end_date: event?.endDate ?? null,
    legs: markets.filter((m) => ids.has(String(m.id))).map(legOf).filter(Boolean),
    all_legs: markets.map(legOf).filter(Boolean),
    leg_labels: Object.fromEntries(markets.filter((m) => ids.has(String(m.id)))
      .map((m) => [String(m.id), (m.groupItemTitle != null && String(m.groupItemTitle).trim()) || m.question])),
    proof,
  };
}

/** A leg's settled side as priceLeg's chain sees it: settled price 1 → 'yes', 0 → 'no', else null. */
export function settledSide(midpointSource, midpoint) {
  if (midpointSource !== 'resolved_settlement') return null;
  const p = Number(midpoint);
  return p === 1 ? 'yes' : p === 0 ? 'no' : null;
}

/** Live snapshot for a proven ladder (fetchCategoricalSnapshot shape; outcomes carry market_id + settled). */
export async function fetchDeadlineCdfSnapshot(meta, slug) {
  const live = await priceCategoricalMeta(meta, slug, new Date().toISOString(), 1);
  live.outcomes.forEach((o, k) => {
    o.market_id = meta.legs[live.raw_inputs[k].threshold].market_id;
    o.settled = settledSide(o.midpoint_source, live.raw_inputs[k].midpoint);
  });
  live.leg_labels = meta.leg_labels ?? {}; // supplementary, never hashed
  return live;
}

/**
 * Gamma-only per-rung lifecycle signals (no CLOB). Safe to call on a RESOLVED
 * market, which returns no midpoints — so classification must happen from THIS,
 * before any price fetch (ARCHITECTURE §5). Returns the camelCase shape the
 * lifecycle classifier consumes.
 */
export async function fetchEventStatus(config = null) {
  const meta = await fetchMarketMeta(config);
  return meta.map((m) => ({
    threshold: m.threshold,
    closed: m.closed,
    active: m.active,
    accepting_orders: m.accepting_orders,
    umaResolutionStatus: m.uma_resolution_status,
    outcomes: m.outcomes,
    outcomePrices: m.outcome_prices,
  }));
}

/** Count markets that are closed, inactive, or not accepting orders. */
export function countClosed(status) {
  if (!status) return 0;
  return status.filter((s) => s.closed || !s.active || !s.accepting_orders).length;
}
