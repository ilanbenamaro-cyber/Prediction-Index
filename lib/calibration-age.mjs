// lib/calibration-age.mjs — calibration freshness rules (pure, no I/O). Shared by verify-calibration, plausibility
// rule R16 and the universe run, so the gate, the monitor and the suppression cannot drift apart.
//
// The refresh cron runs daily at 03:30 UTC. One missed run leaves bins ~48 h old at the next run's start, so:
//   * GATE_MAX_AGE_H (30 h): verify-calibration and R16 go RED when the latest bins' built_at OR the newest
//     calibration_markets.processed_at is older than this (one run late + slack).
//   * SUPPRESS_AGE_H (48 h): /api/universe stores no `cal` when the live bins are older than this, so the scan
//     closes open signals (reason bins_stale) instead of rating on old bins (stale bins suppress signals).
// A missing or unparseable timestamp counts as stale (fail loud, D20).

export const GATE_MAX_AGE_H = 30;
export const SUPPRESS_AGE_H = 48;
const H = 3_600_000;

/** Age in hours of an ISO timestamp, or null when absent / unparseable. */
export function ageHours(iso, nowMs) {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? (nowMs - t) / H : null;
}

/** True when bins built at `builtAt` must not rate live signals at `nowMs`. */
export function binsAreStale(builtAt, nowMs, maxH = SUPPRESS_AGE_H) {
  const a = ageHours(builtAt, nowMs);
  return a === null || a > maxH;
}

/**
 * The age gate: RED when the latest bins or the newest ledger row is older than maxH.
 * @param {{binsBuiltAt: string|null|undefined, newestProcessedAt: string|null|undefined, now: number, maxH?: number}} a
 * @returns {{failures: string[], notes: string[], binsAgeH: number|null, ledgerAgeH: number|null}}
 */
export function checkCalibrationAge({ binsBuiltAt, newestProcessedAt, now, maxH = GATE_MAX_AGE_H }) {
  const failures = [],
    notes = [];
  const binsAgeH = ageHours(binsBuiltAt, now);
  const ledgerAgeH = ageHours(newestProcessedAt, now);
  const show = (h) => `${h.toFixed(1)} h`;
  if (binsAgeH === null) failures.push('age: latest bins have no parseable built_at');
  else if (binsAgeH > maxH) failures.push(`age: latest bins built ${binsBuiltAt} are ${show(binsAgeH)} old (> ${maxH} h): the calibration refresh has stalled`);
  if (ledgerAgeH === null) failures.push('age: calibration_markets has no parseable processed_at (empty ledger?)');
  else if (ledgerAgeH > maxH)
    failures.push(`age: newest calibration_markets.processed_at ${newestProcessedAt} is ${show(ledgerAgeH)} old (> ${maxH} h): no market processed since`);
  if (binsAgeH !== null && ledgerAgeH !== null) notes.push(`age: bins ${show(binsAgeH)}, ledger ${show(ledgerAgeH)} (limit ${maxH} h)`);
  return { failures, notes, binsAgeH, ledgerAgeH };
}
