// lib/opportunities-view.mjs — the pure "load -> page state" step shared by `/`, the /markets landing and the market
// page sidebar (SERVER code: safeError logs with node:crypto refs). The reader is injected so node --test can drive
// it with a throwing one. A failed read is ALWAYS the error state with a ref, never an empty list: "None right now"
// on a read error tells a trader nothing is there when something may be (fail loud, D20).
import { safeError } from './safe-error.mjs';
import { buildOpportunities, parseOppParams, forEvent } from './opportunities-format.mjs';

export const OPPS_ERROR_TITLE = 'Couldn’t load opportunities';

/**
 * @param {() => Promise<any>} read  lib/opportunities-read.mjs readOpportunities (or a fake)
 * @param {{filters?: any, nowMs?: number, context: string, onError?: typeof safeError}} o
 * @returns {Promise<{ok: true, data: any, view: any} | {ok: false, ref: string}>}
 */
export async function loadOpportunities(read, { filters, nowMs = Date.now(), context, onError = safeError }) {
  let data;
  try {
    data = await read();
  } catch (e) {
    return { ok: false, ref: onError(e, context).ref };
  }
  return { ok: true, data, view: buildOpportunities({ ...data, filters: filters ?? parseOppParams({}), nowMs }) };
}

/** Market pages list every tradable opportunity, small ones included. */
export const MARKET_FILTERS = parseOppParams({ small: '1' });

/** The /markets landing: markets with opportunities, most first. error -> {state:'error'}, never 'empty'. */
export function landingState(res, limit = 30) {
  if (!res.ok) return { state: 'error', ref: res.ref };
  const seen = new Map();
  for (const it of res.view.table) {
    if (!it.eventSlug) continue;
    const cur = seen.get(it.eventSlug) ?? { slug: it.eventSlug, title: it.kind === 'statistical' ? (it.eventTitle ?? it.title) : it.title, n: 0 };
    cur.n += 1;
    seen.set(it.eventSlug, cur);
  }
  const markets = [...seen.values()].sort((a, b) => b.n - a.n).slice(0, limit);
  return markets.length ? { state: 'list', markets } : { state: 'empty' };
}

/** A market page's sidebar: the same cached list filtered to one event. error -> {state:'error'}, never 'empty'. */
export function sidebarState(res, slug) {
  if (!res.ok) return { state: 'error', ref: res.ref };
  const items = forEvent(res.view, slug);
  return items.length ? { state: 'list', items } : { state: 'empty' };
}
