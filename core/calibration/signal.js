// core/calibration/signal.js — calibration signal for one open market from its real order books. Pure, no I/O.
// Statistical, not guaranteed. Never fabricates: no witness (no ask), unknown fee, ineligible market, no live
// bin, or no edge at the pessimistic bound -> no signal at all (never a row).
//
// Rule (design §4.5): YES if lo − ask − fee(ask) > 0; NO if (1 − hi) − askNO − fee(askNO) > 0, where the bin is
// the live bin of the side's implied YES price at the BOOK's best ask (never the gamma quote that chose the
// candidate). Size walk: ask levels ascending while the bound condition holds AND the level stays in the
// same band (a bin's rate is never applied to a price outside its band); fees summed per level.
// Direction guard (owner decision 2026-12-07, plan open question 1 (a)): a side is rated only when it agrees with
// the bin's measured bias — YES only in an 'over' bin (YES resolves more often than priced), NO only in an 'under'
// bin. Without it a wide band rates where an ask sits inside the band, not the bin's bias.
// Price-gap guard (DQ P0-3): a level is rated only when its implied YES price is near bin.meanPrice — a bin's rate
// belongs to the prices its samples were taken at, not to the whole band. v2 (calibration methodology 2.x, owner knob
// maxGapBandFraction): within that fraction (½) of the bin's band width. v1 bins (PR 1.11 stopgap): within
// maxGapFromBinMean (1¢). The rule comes from the config the caller rates with — ratingConfigOf(the bins' stored
// knobs) — so a v1 bins row is never rated with v2 bands or vice versa. Enforced in walkSide, the findCandidates
// prefilter and verify-calibration's checkSignal through the one predicate nearBinMean.
// Fee model (PR 4.2, owner item O4): the buy fee may be charged in USDC (rate·p·(1−p)) or taken in shares
// (rate·(1−p) shares per share bought, so a winning share pays 1 − rate·(1−p)). Until a real fill settles it the order
// is topped up (owner ruling): buy enough that `shares` remain under the share model; EV and the bound are per
// delivered share and the worse of the two models (always the USDC one at that sizing). See walkSide.
import { createHash } from 'node:crypto';
import { normalizeAsks } from '../edges/book.js';
import { canonicalJson } from '../edges/detect.js';
import { FEE_MODEL, shareFeeOf } from '../edges/fee-models.js';
import { bandOf, horizonOfDays } from './stats.js';
import { isYesNoExact } from './sample.js';
import { binKey } from './bins.js';
import CONFIG from './config.json' with { type: 'json' };

const DAY_MS = 86_400_000;
const EPS = 1e-9;
const r6 = (x) => Math.round(x * 1e6) / 1e6;
/** Owner decision (a): the only side a bin's measured bias supports. null (no direction) -> neither. */
export const sideAgreesWithBin = (side, bin) => (side === 'YES' ? bin?.direction === 'over' : bin?.direction === 'under');
/**
 * Price-gap guard: is a level's implied YES price close enough to the bin's mean sample price? With
 * cfg.maxGapBandFraction (v2) the limit is that fraction of the width of `band` (cfg.bands[band + 1] − cfg.bands[band]);
 * otherwise cfg.maxGapFromBinMean (v1, absolute). No mean price -> false (never rated). A missing/invalid knob or band
 * throws: the guard must never silently vanish.
 * Tail rule (v2, parent ruling 2026-12-18): with cfg.tailExclusion, an implied YES price in an excluded tail
 * (<= atOrBelow or >= atOrAbove) is never rated: no sample of the bins supports that price.
 * @param {number} impliedYes @param {any} bin @param {any} [cfg] rating config (ratingConfigOf) @param {number} [band]
 */
export function nearBinMean(impliedYes, bin, cfg = CONFIG, band = undefined) {
  if (inExcludedTail(impliedYes, cfg)) return false;
  let gap;
  if (cfg.maxGapBandFraction !== undefined && cfg.maxGapBandFraction !== null) {
    const f = cfg.maxGapBandFraction;
    if (typeof f !== 'number' || !Number.isFinite(f) || f < 0) throw new TypeError(`calibration config: maxGapBandFraction must be a number >= 0, got ${f}`);
    const b = cfg.bands;
    if (!Number.isInteger(band) || !Array.isArray(b) || band < 0 || band >= b.length - 1) throw new TypeError(`nearBinMean: band ${band} is not a band of the rating config`);
    gap = f * (b[band + 1] - b[band]);
  } else {
    gap = cfg.maxGapFromBinMean;
    if (typeof gap !== 'number' || !Number.isFinite(gap) || gap < 0) throw new TypeError(`calibration config: maxGapFromBinMean must be a number >= 0, got ${gap}`);
  }
  const mean = bin?.meanPrice;
  if (typeof mean !== 'number' || !Number.isFinite(mean) || !Number.isFinite(impliedYes)) return false;
  return Math.abs(impliedYes - mean) <= gap + EPS;
}
/** Is an implied YES price in a tail the rating config's bins excluded? (v1 rating configs carry no tails: false.) */
export function inExcludedTail(impliedYes, cfg = CONFIG) {
  const t = cfg.tailExclusion;
  if (t === undefined || t === null) return false;
  if (!Number.isFinite(t.atOrBelow) || !Number.isFinite(t.atOrAbove)) throw new TypeError('calibration config: tailExclusion {atOrBelow, atOrAbove} must be numbers');
  return !(impliedYes > t.atOrBelow && impliedYes < t.atOrAbove);
}
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export const signalId = (marketId, side) => sha256(`calibration|${marketId}|${side}`).slice(0, 16);

function minOrderOf(book) {
  const raw = book?.min_order_size;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Open-market eligibility (C5, C6, Yes/No). Returns the horizon id, or null when ineligible. */
export function openHorizon(candidate, nowMs, cfg = CONFIG) {
  if (!candidate || !isYesNoExact(candidate.outcomes)) return null;
  if (!(Number(candidate.volume) >= cfg.openMinVolume)) return null;
  const endMs = Date.parse(candidate.endDate);
  if (!Number.isFinite(endMs)) return null;
  if (endMs - nowMs < cfg.minHoursToEnd * 3_600_000) return null;
  return horizonOfDays((endMs - nowMs) / DAY_MS, cfg);
}

/** One price's edge at the pessimistic bound per DELIVERED share under the worse fee model at top-up sizing
 *  (PR 4.2): bound − (p + fee(p)) / (1 − fee(p)/p). Used by the findCandidates prefilter so it ranks like walkSide. */
export function worstBoundEdge(bound, p, feeFn) {
  return bound - (p + feeFn(p)) / (1 - shareFeeOf(feeFn)(p));
}

/**
 * Size walk for one side. Exported for the verify gate's replay. Stops at the first level that fails the bound,
 * leaves the band, or fails the price-gap guard (implied YES: p for YES, 1 − p for NO; v2: also an implied price in
 * an excluded tail). `cfg` is the rating config of the bins version (ratingConfigOf).
 * `topUp` (PR 4.2 owner ruling; every new signal): each level is bought whole and delivers size·(1 − f_s) shares if the
 * fee is taken in shares (f_s = fee(p)/p = rate·(1−p)); `shares` = delivered, `buyShares` = bought. Per delivered
 * share: perShareCost = cost/shares, perShareFee = USDC fee of the bought shares/shares, and
 *   share model: evShareFee = rate − perShareCost        USDC model: evUsdcFee = rate − perShareCost − perShareFee
 *   evPerShare = the smaller; edgeAtBound = bound − perShareCost − perShareFee; a level is rated only while
 *   bound − (p + fee(p))/(1 − f_s) > 0.
 * Without it: the pre-4.2 USDC-only rule, kept to replay signals stored under it.
 * @returns {null | {levels:{price:number,size:number}[], shares, perShareCost, perShareFee, evPerShare, edgeAtBound,
 *   evUsdcFee?, evShareFee?, buyShares?}}
 */
export function walkSide({ ladder, side, band, bin, feeFn, maxLevels = CONFIG.maxLevels, cfg = CONFIG, topUp = false }) {
  const bound = side === 'YES' ? bin.lo : 1 - bin.hi;
  const rate = side === 'YES' ? bin.rate : 1 - bin.rate;
  const implied = (p) => (side === 'YES' ? p : r6(1 - p)); // r6: 1 − 0.8 is 0.19999… in floats (wrong band)
  const shareFeeFn = shareFeeOf(feeFn);
  const levels = [];
  let shares = 0, bought = 0, cost = 0, fees = 0;
  for (const lv of ladder.slice(0, maxLevels)) {
    const f = feeFn(lv.price);
    const keep = topUp ? 1 - shareFeeFn(lv.price) : 1;
    if (!(keep > EPS)) break;
    if (!(bound - (lv.price + f) / keep > EPS)) break;
    if (bandOf(implied(lv.price), cfg) !== band) break;
    if (!nearBinMean(implied(lv.price), bin, cfg, band)) break; // price-gap guard
    levels.push({ price: lv.price, size: lv.size });
    shares += lv.size * keep;
    bought += lv.size;
    cost += lv.size * lv.price;
    fees += lv.size * f;
  }
  if (!levels.length) return null;
  const perShareCost = cost / shares, perShareFee = fees / shares;
  const evUsdc = rate - perShareCost - perShareFee, boundUsdc = bound - perShareCost - perShareFee;
  const base = { levels, shares: r6(shares), perShareCost: r6(perShareCost), perShareFee: r6(perShareFee), evPerShare: r6(evUsdc), edgeAtBound: r6(boundUsdc) };
  if (!topUp) return base;
  const evShares = rate - perShareCost;
  return { ...base, evPerShare: r6(Math.min(evUsdc, evShares)), evUsdcFee: r6(evUsdc), evShareFee: r6(evShares), buyShares: r6(bought) };
}

/**
 * @param {object} candidate { marketId, eventId, question, endDate, category, volume, outcomes, yesToken, noToken, fee }
 * @param {Map<string, object>} books asset id -> raw CLOB book
 * @param {{liveBins?: Record<string, object>, binsVersion?: string, binsBuiltAt?: string|null, feeFnOf?: (t:string)=>Function|null,
 *          feeInfoOf?: (t:string)=>object|null, now?: number|Date}} [opts] feeFnOf is required (a missing one throws TypeError)
 * @returns {object[]} signals (0..2)
 */
export function detectCalibration(candidate, books, { liveBins, binsVersion, binsBuiltAt, feeFnOf, feeInfoOf = () => null, now } = {}, cfg = CONFIG) {
  if (typeof feeFnOf !== 'function') throw new TypeError('detectCalibration: feeFnOf is required');
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(nowMs)) throw new TypeError('detectCalibration: now is required');
  if (!liveBins || typeof liveBins !== 'object') return [];
  if (candidate?.resolution === 'disputed') return []; // PR 6.4: a disputed market never gets a signal (defence in depth)
  const horizon = openHorizon(candidate, nowMs, cfg);
  if (!horizon) return [];
  const yesId = String(candidate.yesToken);
  const noId = String(candidate.noToken);
  const feeFn = feeFnOf(yesId);
  if (typeof feeFn !== 'function') return []; // unknown fee -> no signal, never a zero-fee one
  const endMs = Date.parse(candidate.endDate);

  const out = [];
  for (const side of ['YES', 'NO']) {
    const assetId = side === 'YES' ? yesId : noId;
    const book = books?.get(assetId);
    const ladder = normalizeAsks(book);
    if (!ladder) continue; // witness: no real ask, no signal
    const ask = ladder[0].price;
    const impliedYes = side === 'YES' ? ask : r6(1 - ask);
    const band = bandOf(impliedYes, cfg);
    if (band === null) continue;
    const key = binKey(candidate.category, band, horizon);
    const bin = liveBins[key];
    if (!bin) continue;
    if (!sideAgreesWithBin(side, bin)) continue; // direction guard (a)
    const w = walkSide({ ladder, side, band, bin, feeFn, cfg, topUp: true });
    if (!w) continue;
    const minOrderShares = minOrderOf(book);
    const reason = minOrderShares !== null && w.shares < minOrderShares ? 'below_min_order' : null;
    const booksUsed = [w.levels];
    out.push({
      id: signalId(candidate.marketId, side),
      kind: 'calibration',
      marketId: String(candidate.marketId),
      eventId: candidate.eventId == null ? null : String(candidate.eventId),
      question: candidate.question ?? null,
      ...(candidate.slug ? { slug: candidate.slug } : {}), // display only
      ...(candidate.eventSlug ? { eventSlug: candidate.eventSlug } : {}),
      ...(candidate.eventTitle ? { eventTitle: candidate.eventTitle } : {}),
      ...(candidate.resolution === 'proposed' ? { resolution: 'proposed' } : {}), // PR 6.4: UMA proposal running (chip)
      side,
      token: assetId,
      category: candidate.category,
      band,
      horizon,
      binKey: key,
      binsVersion,
      ...(binsBuiltAt ? { binsBuiltAt } : {}), // when the rating bins were built (omitted when unknown); display only
      bin: { n: bin.n, k: bin.k, rate: bin.rate, lo: bin.lo, hi: bin.hi, meanPrice: bin.meanPrice, direction: bin.direction ?? null },
      ask,
      impliedYes,
      shares: w.shares,
      perShareCost: w.perShareCost,
      perShareFee: w.perShareFee,
      evPerShare: w.evPerShare, // the worse of the two fee models (PR 4.2)
      netPerShare: w.evPerShare, // lets lib/edges-diff isResized work unchanged
      edgeAtBound: w.edgeAtBound,
      feeModel: FEE_MODEL,
      evUsdcFee: w.evUsdcFee,
      evShareFee: w.evShareFee,
      buyShares: w.buyShares, // shares to buy (≥ shares: the top-up for a fee taken in shares)
      daysToEnd: r6((endMs - nowMs) / DAY_MS),
      endDate: new Date(endMs).toISOString(),
      minOrderShares,
      tradable: reason === null,
      reason,
      feeInfo: feeInfoOf(assetId) ?? null,
      booksSha256: sha256(canonicalJson(booksUsed)),
      booksUsed,
      computedAt: new Date(nowMs).toISOString(),
    });
  }
  return out;
}
