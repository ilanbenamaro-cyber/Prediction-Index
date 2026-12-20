// lib/ingest/fees.mjs — pure: gamma fee fields -> per-share taker fee functions of price, under BOTH fee models
// (PR 4.2, owner item O4: which asset a buy's fee is taken in is unconfirmed until one real fill settles it).
// Measured 2026-12-01: fee = rate * p * (1 - p), taker only, valid when exponent === 1.
// Unknown formula (other exponent / not takerOnly / missing schedule) -> null, never a guess.
import { shareFeeOf, FEE_MODEL } from '../../core/edges/fee-models.js';

export { FEE_MODEL };

/** Model (a), fee in USDC: rate·p·(1−p) USDC per share bought. null when the formula is unknown. */
export function feeFnFromSchedule(fees) {
  if (!fees || typeof fees !== 'object') return null;
  if (fees.feesEnabled === false) return () => 0;
  if (fees.feesEnabled !== true) return null;
  const s = fees.feeSchedule;
  if (!s || s.takerOnly !== true || s.exponent !== 1) return null;
  const rate = Number(s.rate);
  if (!Number.isFinite(rate)) return null;
  return (price) => rate * price * (1 - price);
}

/** Model (b), fee in shares: rate·(1−p) shares lost per share bought (the leg pays out 1 − rate·(1−p) per share).
 *  null when the formula is unknown. */
export function shareFeeFnFromSchedule(fees) {
  const usdc = feeFnFromSchedule(fees);
  return usdc ? shareFeeOf(usdc) : null;
}

/** Both models, or null when the formula is unknown. */
export function feeModelsFromSchedule(fees) {
  const usdc = feeFnFromSchedule(fees);
  return usdc ? { usdc, shares: shareFeeOf(usdc) } : null;
}
