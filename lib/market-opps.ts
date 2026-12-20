import 'server-only';
// lib/market-opps.ts — the opportunities of ONE market page (PR 5.4): the same cached list the home page and the
// /markets landing read (lib/opportunities-read.mjs, 30 s), filtered to the event. A read error is the error state with
// a ref, never "None right now" (lib/opportunities-view.mjs).
import { readOpportunities } from '@/lib/opportunities-read.mjs';
import { loadOpportunities, sidebarState, MARKET_FILTERS } from '@/lib/opportunities-view.mjs';

export async function loadMarketOpps(slug: string) {
  return sidebarState(await loadOpportunities(readOpportunities, { filters: MARKET_FILTERS, context: `market sidebar ${slug}` }), slug);
}
