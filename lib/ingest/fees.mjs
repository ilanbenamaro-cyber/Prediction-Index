// lib/ingest/fees.mjs — pure: gamma fee fields -> per-share taker fee function of price.
// Measured 2026-12-01: fee = rate * p * (1 - p), taker only, valid when exponent === 1.
// Unknown formula (other exponent / not takerOnly / missing schedule) -> null, never a guess.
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
