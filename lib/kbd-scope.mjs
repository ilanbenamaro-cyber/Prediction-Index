// lib/kbd-scope.mjs — where the single-key shortcuts may fire (PURE, client-safe; audit 2026-12 FE P0-1).
// WCAG 2.1.1 / 2.1.4: arrows must scroll every page that has no rail, and character keys need a focus scope and an
// off switch. So a shortcut is intercepted only when ALL hold:
//   - shortcuts are switched on (the `?` legend toggle, persisted in localStorage under KBD_STORAGE_KEY);
//   - the page uses it: nav keys (↑/↓/j/k/Enter move/open the rail cursor) only on /watchlist, where the rail is;
//     action keys (r refresh, h verify hash) on /watchlist and on a market page (/markets?m=…);
//   - the key event's target is the page body or a non-interactive part of the rail (never an input, select,
//     textarea, contentEditable, button or link, so native keys on focused controls keep working).

export const KBD_STORAGE_KEY = 'kbd-shortcuts';
export const NAV_KEYS = ['ArrowDown', 'ArrowUp', 'j', 'k', 'Enter'];
export const ACTION_KEYS = ['r', 'R', 'h', 'H'];

const INTERACTIVE = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A']);

/** localStorage value → enabled (default on; only an explicit 'off' disables). */
export const shortcutsEnabled = (stored) => stored !== 'off';

/**
 * @param {{key:string, pathname:string, search?:string, enabled?:boolean,
 *          target:{tagName?:string, isContentEditable?:boolean, inRail?:boolean}|null}} a
 * @returns {boolean} true when the key should be handled (and its default prevented)
 */
export function keyInScope({ key, pathname, search = '', enabled = true, target }) {
  if (!enabled) return false;
  const nav = NAV_KEYS.includes(key);
  if (!nav && !ACTION_KEYS.includes(key)) return false;
  const onWatchlist = pathname === '/watchlist';
  const onMarket = pathname === '/markets' && new URLSearchParams(search).has('m');
  if (nav ? !onWatchlist : !(onWatchlist || onMarket)) return false;
  const tag = String(target?.tagName ?? '').toUpperCase();
  if (!tag || target?.isContentEditable || INTERACTIVE.has(tag)) return false;
  return tag === 'BODY' || tag === 'HTML' || target?.inRail === true;
}
