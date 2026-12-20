// lib/opportunities-view.d.mts — types for lib/opportunities-view.mjs (discriminated page states).
import type { safeError } from './safe-error.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
export declare const OPPS_ERROR_TITLE: string;
export declare const MARKET_FILTERS: any;
export type LoadResult = { ok: true; data: any; view: any } | { ok: false; ref: string };
export declare function loadOpportunities(
  read: () => Promise<any>,
  o: { filters?: any; nowMs?: number; context: string; onError?: typeof safeError },
): Promise<LoadResult>;
export type LandingMarket = { slug: string; title: string; n: number };
export declare function landingState(
  res: LoadResult,
  limit?: number,
): { state: 'error'; ref: string } | { state: 'empty' } | { state: 'list'; markets: LandingMarket[] };
export declare function sidebarState(res: LoadResult, slug: string): { state: 'error'; ref: string } | { state: 'empty' } | { state: 'list'; items: any[] };
