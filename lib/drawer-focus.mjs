// lib/drawer-focus.mjs — the pure half of components/ui/Drawer.tsx (PR 5.3; audit FE P0-2, VX P2-11). CLIENT-SAFE.
//   • from 860px up the drawer is a side panel beside the list: focus moves to its heading, the page stays usable;
//   • below 860px it is a modal sheet (role="dialog" aria-modal): the rest of the page is made inert, Tab and
//     Shift+Tab wrap inside it, Escape closes it, and focus goes back to the control that opened it.
// The DOM work lives in the component; the decisions (which width is modal, where Tab goes, what to focus on return)
// live here so node --test can hold them.

/** Breakpoint from the design system (5.: 640 / 860 / 1120). Below it the drawer is a modal sheet. */
export const DRAWER_SIDE_MIN_PX = 860;
export const isModalWidth = (w) => typeof w === 'number' && Number.isFinite(w) && w < DRAWER_SIDE_MIN_PX;
/** The media query the component listens to (kept beside the number it encodes). */
export const MODAL_QUERY = `(max-width: ${DRAWER_SIDE_MIN_PX - 0.02}px)`;

/** Elements Tab can reach inside the drawer (disabled and tabindex=-1 excluded). */
export const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab goes inside a trap. `index` is the focused element's position among the `count` focusables (-1 when focus
 * is on something else, e.g. the heading or outside); `back` is Shift+Tab. Returns the index to focus, or null to let
 * the browser move focus (only when the move stays inside: not at either end).
 * @param {number} index @param {number} count @param {boolean} back @returns {number | null}
 */
export function trapNext(index, count, back) {
  if (!(count > 0)) return null; // nothing focusable: the caller keeps focus on the drawer itself
  if (index < 0) return back ? count - 1 : 0;
  if (back && index === 0) return count - 1;
  if (!back && index === count - 1) return 0;
  return null;
}

/** The data attribute an opener carries, and the selector that finds it again after the drawer closes. */
export const OPENER_ATTR = 'data-opens';
export const openerSelector = (key) => `[${OPENER_ATTR}="${String(key).replace(/["\\]/g, '')}"]`;

/** Siblings never made inert: the drawer's own backdrop (it closes the sheet), scripts, and the router's live-region
 *  announcer (it must still announce the page change). */
export const KEEP_LIVE = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NEXT-ROUTE-ANNOUNCER']);
export const BACKDROP_FIELD = 'drawer-backdrop';
const keep = (n) => KEEP_LIVE.has(String(n?.tagName ?? '').toUpperCase()) || n?.getAttribute?.('data-field') === BACKDROP_FIELD;

/**
 * The siblings to make inert for a modal drawer: walking from the drawer up to <body>, every sibling of every
 * ancestor, except KEEP_LIVE ones. Pure over a minimal node shape so it can be tested without a DOM.
 * @template N
 * @param {N & { parentElement?: any }} el @param {(n: any) => any[]} childrenOf
 * @returns {any[]}
 */
export function inertSiblings(el, childrenOf) {
  const out = [];
  let node = el;
  while (node && node.parentElement) {
    const parent = node.parentElement;
    for (const sib of childrenOf(parent)) if (sib !== node && !keep(sib)) out.push(sib);
    if (parent.tagName === 'BODY') break;
    node = parent;
  }
  return out;
}
