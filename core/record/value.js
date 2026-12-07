// core/record/value.js — the one rule for "is this edge/signal worth counting". Pure, no I/O, no clock.

/** Rows whose total net profit is below this are dust: hidden by default and never scored. */
export const DUST_USD = 1;

/** Total net profit in USD. Calibration signals carry per-share EV; edges carry total `net`.
 *  @param {{kind?: string, net?: number, evPerShare?: number, shares?: number}} payload */
export function valueUsdOf(payload) {
  return payload.kind === 'calibration' ? payload.evPerShare * payload.shares : payload.net;
}

/** Counted = tradable and worth at least DUST_USD.
 *  @param {{tradable?: boolean, kind?: string, net?: number, evPerShare?: number, shares?: number}} payload */
export function isCounted(payload) {
  return payload.tradable === true && valueUsdOf(payload) >= DUST_USD;
}
