// core/edges/resolution.js — UMA resolution state of a gamma market (PR 6.4, closes DQ P1-9 in part). Pure, no I/O.
//
// Survey (notes/2026-12-resolution-risk-active.md, 2026-12-19, every open event + 600 recently closed markets): on a
// TRADABLE market (active, not closed, accepting orders) gamma's `umaResolutionStatus` is absent, 'proposed' or
// 'disputed'; 'resolved' appears only on closed markets. It always equals the last entry of the `umaResolutionStatuses`
// history, so only the current status is read. Nothing else is recognised (D12/gotcha 6: never invent an enum value):
// any other or unparseable value reads as null (no flag), never as a guess.
//   proposed  an outcome was proposed to the UMA oracle and the liveness window is running: a neutral chip only;
//   disputed  a proposal was disputed (it goes to a new proposal or to the DVM vote): the leg may settle late or
//             differently from its wording, so an edge with a disputed leg is never "guaranteed" (reason
//             `resolution_disputed`, D28) and a disputed market never gets a calibration signal.

/** The rule marker stored on every edge computed with this rule (its presence = the 6.4 reason order). */
export const RESOLUTION_RULE = 'uma_status_v1';

/** The statuses this rule flags, mildest first. */
export const RESOLUTION_FLAGS = Object.freeze(['proposed', 'disputed']);

/** gamma market -> 'proposed' | 'disputed' | null, from `umaResolutionStatus` only (exact, case-sensitive as served). */
export function resolutionOf(market) {
  const v = market?.umaResolutionStatus;
  return v === 'proposed' || v === 'disputed' ? v : null;
}

/** The worst flag of a list (disputed > proposed), null when none is flagged. */
export function worstResolution(values) {
  let worst = null;
  for (const v of values ?? []) {
    if (v === 'disputed') return 'disputed';
    if (v === 'proposed') worst = 'proposed';
  }
  return worst;
}
