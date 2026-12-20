// lib/live-quote.mjs — the Trade-button model for an opportunity (PURE, client-safe; audit 2026-12 CQ P0-4).
// The server renders it with the quote's server-side staleness; the LiveQuote client island re-runs the shared
// isStale (lib/staleness.mjs) every TICK_MS and re-renders it, so a tab left open never keeps a kind-coloured
// Trade button on an aged quote (D28 "stale never tradable", D31 "never a green Trade button when stale").
import { isStale } from './staleness.mjs';

export const TICK_MS = 15_000;
/** Every Trade link's origin (lib/screener-format.mjs polymarketUrl); compact table rows carry only the path. */
export const POLYMARKET_ORIGIN = 'https://polymarket.com';
export const REFRESH_MIN_MS = 60_000;
export const AGED_TEXT = 'View · quote aged';

/**
 * @param {{kind:'guaranteed'|'statistical', tradable:boolean, stale:boolean, variant?:'card'|'drawer'|'ext', legs?:number}} a
 *   `tradable` is the server's verdict (already false when stale at render); `stale` is the CURRENT clock verdict.
 * @returns {{live:boolean, aged:boolean, className:string, text:string, title:string}}
 */
export function quoteButton({ kind, tradable, stale, variant = 'card', legs = 1 }) {
  const live = tradable === true && stale !== true; // a kind colour only for a fresh, tradable quote
  const aged = stale === true;
  const g = kind === 'guaranteed';
  if (variant === 'ext') {
    return {
      live,
      aged,
      className: live ? `opp-ext ${g ? 'tone-g' : 'tone-s'}` : 'opp-ext is-quiet',
      text: '↗',
      title: live ? 'Trade on Polymarket' : aged ? `${AGED_TEXT} (Polymarket)` : 'View on Polymarket',
    };
  }
  const text = live
    ? variant === 'drawer' && g && legs > 1
      ? 'Trade the legs on Polymarket ↗'
      : 'Trade on Polymarket ↗'
    : aged
      ? `${AGED_TEXT} ↗`
      : 'View on Polymarket ↗';
  const base = live ? `btn ${g ? 'btn-g' : 'btn-s'}` : 'btn btn-quiet';
  return { live, aged, className: variant === 'drawer' ? `${base} btn-block` : base, text, title: text };
}

/** Clock verdict for a quote: the shared rule, nothing local. */
export const quoteAged = (computedAt, nowMs = Date.now()) => isStale(computedAt, nowMs);

/** Refresh the page (fetch a fresh quote) only for an aged quote, only while the tab is visible, at most once per
 *  REFRESH_MIN_MS across the whole page (lastRefreshMs is shared by every island). */
export function shouldRefresh({ aged, visible, lastRefreshMs, nowMs }) {
  return aged === true && visible === true && nowMs - lastRefreshMs >= REFRESH_MIN_MS;
}
