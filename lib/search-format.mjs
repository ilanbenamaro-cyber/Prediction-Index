// lib/search-format.mjs — the search box's states (PR 5.4, VX P1-12), pure so they are tested without a browser:
// what a /api/search answer means for the overlay, what an empty result says, and the label of each market type.
//
// Fail loud (D20): a failed search is an error line with the reference the server logged, never "no results"; an empty
// answer names what search covers, so "nothing here" never reads as "this site doesn't cover politics or sports".

/** Results shown per search (was 8: the first page was mostly finished markets, then filtered to nothing). */
export const SEARCH_LIMIT = 15;

/** The type chip per market shape; a board we cannot price stays in the list with "Not priced" (never hidden). */
export const TYPE_LABEL = {
  binary: 'Yes/No',
  survival: 'Ladder',
  bucket_pmf: 'Ranges',
  directional_touch: 'Touch',
  categorical: 'Outcomes',
  deadline_cdf: 'Timing',
  unsupported: 'Not priced',
};

/** The chip for a result type; an unclassifiable board (null) is labelled like an unsupported one. */
export function typeLabel(type) {
  return TYPE_LABEL[type] ?? TYPE_LABEL.unsupported;
}

/** Why a result is "Not priced", for its tooltip. null for a priced type. */
export function typeNote(type) {
  return type && type !== 'unsupported' && TYPE_LABEL[type] ? null : 'We show this market but do not price it: its outcomes are not a structure we can verify.';
}

/**
 * Turn a /api/search response into the overlay's state.
 * @param {number} status HTTP status @param {unknown} body parsed JSON (or null when it did not parse)
 * @returns {{ kind: 'results', results: any[] } | { kind: 'error', ref: string | null }}
 */
export function searchOutcome(status, body) {
  const b = /** @type {{ results?: unknown, ref?: unknown }} */ (body ?? {});
  if (status < 200 || status >= 300 || !Array.isArray(b.results)) {
    return { kind: 'error', ref: typeof b.ref === 'string' && b.ref ? b.ref : null };
  }
  return { kind: 'results', results: b.results };
}

/** The error line: what failed, the reference to quote, what to do. */
export function searchErrorText(ref) {
  return ref
    ? `Search failed (reference ${ref}). Polymarket's search did not answer; try again in a moment.`
    : 'Search failed: the request did not reach the server. Check your connection and try again.';
}

/** The empty state: no match, and what search covers. */
export function searchEmptyText(q) {
  return `No open Polymarket markets match “${String(q ?? '').trim()}”. Search covers open Polymarket events by title, every type (the ones we do not price are labelled); finished markets are left out.`;
}

/** What the polite live region says once results arrive (PR 5.9, FE P1-11): the count, and how to move through them. */
export function searchCountText(n) {
  const k = Math.max(0, Math.floor(Number(n)) || 0);
  if (k === 0) return '';
  return `${k} market${k === 1 ? '' : 's'} found. Use the up and down arrows to choose, Enter to open.`;
}
