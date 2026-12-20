// lib/live-quote.d.mts — types for lib/live-quote.mjs.
export declare const TICK_MS: number;
export declare const POLYMARKET_ORIGIN: string;
export declare const REFRESH_MIN_MS: number;
export declare const AGED_TEXT: string;
export type QuoteVariant = 'card' | 'drawer' | 'ext';
export interface QuoteButton {
  live: boolean;
  aged: boolean;
  className: string;
  text: string;
  title: string;
}
export declare function quoteButton(a: {
  kind: 'guaranteed' | 'statistical';
  tradable: boolean;
  stale: boolean;
  variant?: QuoteVariant;
  legs?: number;
}): QuoteButton;
export declare function quoteAged(computedAt: string | null | undefined, nowMs?: number): boolean;
export declare function shouldRefresh(a: { aged: boolean; visible: boolean; lastRefreshMs: number; nowMs: number }): boolean;
