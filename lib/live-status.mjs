// lib/live-status.mjs — the pure half of the home page's live islands (PR 5.3; audit VX P2-13, P1-13). CLIENT-SAFE.
//   • LiveStatus: the scan dot pulses once when a new scan lands, an "N new" pill counts opportunities first seen
//     since you opened the page, and the page asks the server for fresh data every POLL_MS while the tab is visible;
//   • FirstVisit: a one-line explainer of the two kinds for the first EXPLAINER_VISITS visits (localStorage).

export const POLL_MS = 60_000;
export const PULSE_MS = 1_600;

/** Refresh only while the tab is visible and at most once per POLL_MS. */
export function shouldPoll({ visible, lastMs, nowMs, intervalMs = POLL_MS }) {
  return visible === true && Number.isFinite(lastMs) && Number.isFinite(nowMs) && nowMs - lastMs >= intervalMs;
}

/**
 * Opportunities first seen after `sinceSec` (epoch seconds): the "N new" pill. Unknown first-seen times never count.
 * @param {(number | null)[]} firstSeenSec @param {number} sinceSec @returns {number}
 */
export function countNew(firstSeenSec, sinceSec) {
  if (!Array.isArray(firstSeenSec) || !Number.isFinite(sinceSec)) return 0;
  return firstSeenSec.filter((t) => typeof t === 'number' && Number.isFinite(t) && t > sinceSec).length;
}

export const NEW_WINDOW_SEC = 6 * 3600;

/**
 * What the server sends the pill: the ages in whole MINUTES before `nowMs` (rounded down, so an item never looks older
 * than it is) of the listed opportunities first seen in the last NEW_WINDOW_SEC, sorted: small integers instead of one
 * timestamp per row. Older ones can only count as new on a page left open for over six hours, which the pill does not
 * try to cover (it says what arrived while you were looking).
 * @param {(string | null | undefined)[]} firstSeenIso @param {number} nowMs @returns {number[]}
 */
export function recentAges(firstSeenIso, nowMs) {
  const out = [];
  for (const iso of firstSeenIso ?? []) {
    const a = ageSecAt(iso, nowMs);
    if (a !== null && a <= NEW_WINDOW_SEC) out.push(Math.floor(a / 60));
  }
  return out.sort((x, y) => x - y);
}

/** "1 new" / "4 new"; null at zero (no pill). */
export const newPillText = (n) => (n > 0 ? `${n} new` : null);

/** ISO → epoch seconds (null when unparseable). */
export const epochSec = (iso) => {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
};

/** Seconds since an ISO time at `nowMs` (null when unknown); never negative (clock skew). */
export const ageSecAt = (iso, nowMs) => {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 1000)) : null;
};

export const EXPLAINER_KEY = 'pi.explainer.visits';
export const EXPLAINER_SESSION_KEY = 'pi.explainer.counted';
export const EXPLAINER_VISITS = 3;

export const EXPLAINER_DONE = 'done';

/**
 * The explainer's state from the stored visit count (a string or null) and whether this tab session already counted:
 * shown on visits 1–3, counted once per tab session (a reload or a refresh is not a new visit); "Got it" stores
 * EXPLAINER_DONE so it never shows again.
 * @param {string | null} stored @param {boolean} countedThisSession
 * @returns {{ show: boolean, store: string | null }} `store` is the value to write back (null: leave it)
 */
export function explainerState(stored, countedThisSession) {
  if (stored === EXPLAINER_DONE) return { show: false, store: null };
  const n = /^\d{1,4}$/.test(String(stored ?? '')) ? Number(stored) : 0;
  if (countedThisSession) return { show: n > 0 && n <= EXPLAINER_VISITS, store: null };
  if (n >= EXPLAINER_VISITS) return { show: false, store: null };
  return { show: true, store: String(n + 1) };
}
