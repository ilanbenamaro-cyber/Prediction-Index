// Book normalization + basket walking at executable (ask) prices. Pure, no I/O.
// Never fabricates: invalid levels are dropped; no valid ladder -> null.

import { shareFeeOf, sumTopK } from './fee-models.js';

const r6 = (x) => Math.round(x * 1e6) / 1e6;

export function normalizeAsks(book) {
  const asks = book && Array.isArray(book.asks) ? book.asks : null;
  if (!asks) return null;
  const out = [];
  for (const a of asks) {
    if (!a) continue;
    const price = Number(a.price);
    const size = Number(a.size);
    if (!Number.isFinite(price) || !Number.isFinite(size)) continue;
    if (price <= 0 || price >= 1 || size <= 0) continue;
    out.push({ price, size });
  }
  if (out.length === 0) return null;
  out.sort((x, y) => x.price - y.price);
  return out;
}

/**
 * Walk the basket's ask ladders in lockstep while the next step still pays.
 * `feeOfs[i]` is leg i's USDC fee per share (model a). With `worstOfTwo` (PR 4.2, the rule every new edge uses) the
 * walk also prices model (b), fee in shares (`feeOfs[i](p)/p` shares lost per share bought), and:
 *  - a step after the first is taken only while it pays under BOTH models (per step, model (b) charges the `payout`
 *    largest leg share fees: the worst set of winning legs);
 *  - the result carries `netUsdcFee` (model a), `shareFees` (per leg, shares lost over the whole walk),
 *    `netShareFee` = gross − (sum of the `payout` largest per-leg share losses: at resolution exactly `payout` legs
 *    may be the only winners, so the worst case loses the shares of the legs with the largest losses), and
 *    `net` = the smaller of the two.
 * Without `worstOfTwo` the walk is the pre-4.2 rule (USDC only), kept for replaying rows stored under it.
 * `worstOfTwo` (equal share counts) is an internal cross-check only; edges are served from walkBasketTopUp.
 * @param {{price:number,size:number}[][]} ladders
 * @param {number} payout
 * @param {Array<(price:number)=>number>} feeOfs
 * @param {number} [maxLevels]
 * @param {{worstOfTwo?: boolean}} [opts]
 * @returns {null | {shares:number, cost:number, fees:number, gross:number, net:number, netUsdcFee?:number,
 *   netShareFee?:number, shareFees?:number[], legShares?:number[], perShareCost:number, levelsUsed:any[][], booksTouched:any[], maxLevels:number}}
 */
export function walkBasket(ladders, payout, feeOfs, maxLevels = 10, { worstOfTwo = false } = {}) {
  if (!Array.isArray(ladders) || ladders.length === 0) return null;
  if (ladders.some((l) => !Array.isArray(l) || l.length === 0)) return null;
  if (!Array.isArray(feeOfs) || feeOfs.length !== ladders.length) {
    throw new TypeError('walkBasket: feeOfs.length must equal ladders.length');
  }
  const n = ladders.length;
  const EPS = 1e-9;
  const touched = new Array(n).fill(0);
  const idx = new Array(n).fill(0);
  const rem = ladders.map((l) => l[0].size);
  const used = ladders.map(() => []);
  const shareOfs = worstOfTwo ? feeOfs.map(shareFeeOf) : null;
  const shareFees = new Array(n).fill(0);
  let shares = 0, cost = 0, fees = 0;

  for (let step = 0; step < maxLevels; step++) {
    const prices = ladders.map((l, i) => l[idx[i]].price);
    const sum = prices.reduce((s, p) => s + p, 0);
    const fee = prices.reduce((s, p, i) => s + feeOfs[i](p), 0);
    const stepShareFees = shareOfs ? prices.map((p, i) => shareOfs[i](p)) : null;
    const worstFee = shareOfs ? Math.max(fee, sumTopK(stepShareFees, payout)) : fee;
    if (step === 0) {
      if (!(payout - sum > EPS)) return null;
    } else if (!(payout - sum - worstFee > EPS)) break;

    const q = Math.min(...rem);
    shares += q;
    cost += q * sum;
    fees += q * fee;
    if (stepShareFees) for (let i = 0; i < n; i++) shareFees[i] += q * stepShareFees[i];
    let exhausted = false;
    for (let i = 0; i < n; i++) {
      used[i].push({ price: prices[i], size: q });
      touched[i] = Math.max(touched[i], idx[i] + 1);
      rem[i] -= q;
      if (rem[i] <= 1e-12) {
        idx[i] += 1;
        if (idx[i] >= ladders[i].length) exhausted = true;
        else rem[i] = ladders[i][idx[i]].size;
      }
    }
    if (exhausted) break;
  }

  const gross = shares * payout - cost;
  const netUsdcFee = r6(gross - fees);
  const worst = shareOfs ? (() => {
    const netShareFee = r6(gross - sumTopK(shareFees, payout));
    return { netUsdcFee, netShareFee, shareFees: shareFees.map(r6), net: Math.min(netUsdcFee, netShareFee) };
  })() : { net: netUsdcFee };
  return {
    shares: r6(shares),
    cost: r6(cost),
    fees: r6(fees),
    gross: r6(gross),
    ...worst,
    perShareCost: r6(cost / shares),
    levelsUsed: used,
    booksTouched: ladders.map((l, i) => l.slice(0, touched[i]).map((x) => ({ price: x.price, size: x.size }))),
    maxLevels,
  };
}

/**
 * PR 4.2 (owner ruling): the guaranteed basket with TOP-UP sizing, one instruction that is guaranteed under both fee
 * models. The basket size `shares` (q) counts DELIVERED shares per leg. At a level of leg i priced p, a fee taken in
 * shares leaves 1 − f_s(p) of each share bought (f_s = usdcFee(p)/p = rate·(1−p)), so delivering dq shares there
 * means buying dq / (1 − f_s(p)). f_s is constant within a level, so walking each ladder in delivered units (level
 * capacity size·(1 − f_s)) is exact: no fixed point, and a top-up that does not fit in a level spills to the next
 * level of that leg; the walk stops at book depth like the equal-share walk.
 *   share model: every leg delivers ≥ q, so netShareFee = q·payout − cost (cost of the shares actually bought);
 *   USDC model:  every leg holds q' ≥ q and pays the USDC fee on q' (extra shares not counted: conservative),
 *                so netUsdcFee = q·payout − cost − fees(q').  net = the smaller (always the USDC one).
 * A step is taken only while it pays under both: step 0 needs payout − Σ p/(1 − f_s) > 0 (gross positive), later
 * steps need payout − Σ (p + usdcFee(p))/(1 − f_s) > 0. With zero fees this is exactly the pre-4.2 walk.
 * @param {{price:number,size:number}[][]} ladders
 * @param {number} payout
 * @param {Array<(price:number)=>number>} feeOfs USDC fee per share bought, per leg
 * @param {number} [maxLevels]
 * @returns {null | {shares:number, cost:number, fees:number, gross:number, net:number, netUsdcFee:number,
 *   netShareFee:number, legShares:number[], perShareCost:number, levelsUsed:any[][], booksTouched:any[], maxLevels:number}}
 */
export function walkBasketTopUp(ladders, payout, feeOfs, maxLevels = 10) {
  if (!Array.isArray(ladders) || ladders.length === 0) return null;
  if (ladders.some((l) => !Array.isArray(l) || l.length === 0)) return null;
  if (!Array.isArray(feeOfs) || feeOfs.length !== ladders.length) {
    throw new TypeError('walkBasketTopUp: feeOfs.length must equal ladders.length');
  }
  const n = ladders.length;
  const EPS = 1e-9;
  const shareOfs = feeOfs.map(shareFeeOf);
  const keepAt = (i, lvl) => 1 - shareOfs[i](ladders[i][lvl].price);
  const touched = new Array(n).fill(0);
  const idx = new Array(n).fill(0);
  const rem = ladders.map((l, i) => l[0].size * keepAt(i, 0)); // delivered-share capacity left at the current level
  const used = ladders.map(() => []);
  const bought = new Array(n).fill(0);
  let q = 0, cost = 0, fees = 0;

  for (let step = 0; step < maxLevels; step++) {
    const prices = ladders.map((l, i) => l[idx[i]].price);
    const keep = prices.map((p, i) => 1 - shareOfs[i](p));
    if (keep.some((k) => !(k > EPS))) break; // a fee of a whole share or more: nothing can be delivered
    const effCost = prices.reduce((s, p, i) => s + p / keep[i], 0);
    const effFee = prices.reduce((s, p, i) => s + feeOfs[i](p) / keep[i], 0);
    if (step === 0) {
      if (!(payout - effCost > EPS)) return null;
    } else if (!(payout - effCost - effFee > EPS)) break;

    const dq = Math.min(...rem);
    q += dq;
    let exhausted = false;
    for (let i = 0; i < n; i++) {
      const buy = dq / keep[i];
      bought[i] += buy;
      cost += buy * prices[i];
      fees += buy * feeOfs[i](prices[i]);
      used[i].push({ price: prices[i], size: buy });
      touched[i] = Math.max(touched[i], idx[i] + 1);
      rem[i] -= dq;
      if (rem[i] <= 1e-12) {
        idx[i] += 1;
        if (idx[i] >= ladders[i].length) exhausted = true;
        else rem[i] = ladders[i][idx[i]].size * keepAt(i, idx[i]);
      }
    }
    if (exhausted) break;
  }
  if (!(q > 0)) return null;

  const gross = q * payout - cost;
  const netShareFee = r6(gross);
  const netUsdcFee = r6(gross - fees);
  return {
    shares: r6(q),
    cost: r6(cost),
    fees: r6(fees),
    gross: r6(gross),
    net: Math.min(netUsdcFee, netShareFee),
    netUsdcFee,
    netShareFee,
    legShares: bought.map(r6),
    perShareCost: r6(cost / q),
    levelsUsed: used,
    booksTouched: ladders.map((l, i) => l.slice(0, touched[i]).map((x) => ({ price: x.price, size: x.size }))),
    maxLevels,
  };
}
