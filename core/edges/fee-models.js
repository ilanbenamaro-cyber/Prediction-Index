// core/edges/fee-models.js — the two taker-fee models (PR 4.2, owner item O4). Pure, no I/O.
// Polymarket's docs give the fee formula (rate·p·(1−p)) but not the asset it is collected in. Until one real fill
// settles it (O4), every edge and calibration signal is priced under BOTH and judged on the worse one.
//   (a) 'usdc'  : the fee is charged in USDC on top of the price: usdcFee(p) = rate·p·(1−p) per share bought.
//   (b) 'shares': the same fee value is taken out of the bought shares at the fill price: usdcFee(p)/p = rate·(1−p)
//                 shares per share bought, so each share bought pays out 1 − rate·(1−p) if it wins.
// Derivation and worked example: notes/2026-12-fee-model-active.md.

/** The marker stored on every edge / signal priced under this rule (its presence = the 4.2 rule version): worst of
 *  the two models, with each bought leg topped up by 1/(1 − shareFee) so it delivers the basket size under (b). */
export const FEE_MODEL = 'worst_of_two_topup';

/** Model (b) from model (a): shares lost per share bought at price p. 0 when the USDC fee is 0. */
export function shareFeeOf(usdcFeeFn) {
  return (p) => {
    const f = usdcFeeFn(p);
    return f === 0 ? 0 : f / p;
  };
}

/** Sum of the k largest values (k clamped to [0, n]). */
export function sumTopK(values, k) {
  const kk = Math.max(0, Math.min(values.length, Math.floor(k)));
  return [...values]
    .sort((a, b) => b - a)
    .slice(0, kk)
    .reduce((s, x) => s + x, 0);
}
