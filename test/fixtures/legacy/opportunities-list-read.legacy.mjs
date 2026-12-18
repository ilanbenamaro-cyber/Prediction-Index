// LEGACY ORACLE — verbatim lib/opportunities-list-read.mjs as of enh/integration 8f47078 (PR 1.4, before migration 0027's RPCs
// and narrowed views), imports re-pointed at lib/. Test-only: test/home-read-rpcs.test.js runs it side by side. Do not edit.
// lib/opportunities-list-read.mjs — the Opportunities list read, client injected (SERVER code; lib/opportunities-read.mjs
// wraps it with the service-role client and the 30 s data cache). No 'server-only' import so node --test and the
// read-only egress yardstick can drive it with their own client.
//
// List views (migration 0023): edges_list / calibration_list are the current tables without the order-book witness
// (booksUsed); the per-leg best ask the list prints comes precomputed as edges_list.leg_asks. Degrade rules:
//  - a list view missing (0023 not applied yet: deploy-order safety) -> the old *_current read, booksUsed reduced to
//    the same leg_asks in JS and then dropped, logged loudly as OPPORTUNITIES FALLBACK;
//  - calibration tables missing (calibration migration not applied) -> no statistical signals (unchanged);
//  - any other error throws (the page renders ErrorState with a ref).
// The result is plain JSON (no Map): Next's data cache serializes it with JSON.stringify.
import { readAllPages } from '../../../lib/screener-format.mjs';
import { binsSummary } from '../../../lib/opportunities-format.mjs';

export const DAY_MS = 86_400_000;
export const EDGE_LIST_COLS = 'id, edge, leg_asks, first_seen_at, updated_at';
export const CAL_LIST_COLS = 'id, signal, first_seen_at, updated_at';
const EDGE_OLD_COLS = 'id, edge, first_seen_at, updated_at';
const CAL_OLD_COLS = 'id, signal, first_seen_at, updated_at';

// Only a genuinely missing TABLE/VIEW degrades; a missing column or any other error must fail loudly.
export const isMissingTable = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205'
  || /relation "[^"]+" does not exist|Could not find the table/i.test(e.message ?? ''));

/** JS twin of the edges_list.leg_asks projection: booksUsed[i][0].price per leg (null for an empty ladder). */
export function legAsksFromBooks(booksUsed) {
  if (!Array.isArray(booksUsed)) return null;
  return booksUsed.map((b) => (Array.isArray(b) ? (b[0]?.price ?? null) : null));
}

const withoutBooks = (obj) => {
  if (!obj || typeof obj !== 'object') return obj;
  const { booksUsed: _drop, ...rest } = obj; // eslint-disable-line no-unused-vars
  return rest;
};

/** An edges_current row -> the edges_list row shape (what the view returns). */
export function edgeListRowFromCurrent(r) {
  return { id: r.id, edge: withoutBooks(r.edge), leg_asks: legAsksFromBooks(r.edge?.booksUsed), first_seen_at: r.first_seen_at, updated_at: r.updated_at };
}

/** A calibration_current row -> the calibration_list row shape. */
export function calListRowFromCurrent(r) {
  return { id: r.id, signal: withoutBooks(r.signal), first_seen_at: r.first_seen_at, updated_at: r.updated_at };
}

async function pagedOrEmpty(build) {
  try {
    return await readAllPages(build);
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

/** Read `view`; when the view itself is missing, read `table` with `oldCols` and map each row (loud). */
async function listOrFallback(client, { view, cols, table, oldCols, mapOld, log, tableMayBeMissing }) {
  try {
    return { rows: await readAllPages((from, to) => client.from(view).select(cols).order('id').range(from, to)), fallback: false };
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    log(`OPPORTUNITIES FALLBACK: view ${view} missing (${e.code ?? 'no code'}); reading ${table} with booksUsed — apply migration 0023`);
    const read = (from, to) => client.from(table).select(oldCols).order('id').range(from, to);
    const rows = tableMayBeMissing ? await pagedOrEmpty(read) : await readAllPages(read);
    return { rows: rows.map(mapOld), fallback: true };
  }
}

/**
 * Opened events per id since `sinceIso`. The query shape is what migration 0023's partial indexes serve:
 * `kind = 'opened' and at >= since` (edge_events_opened_at_idx / calibration_events_opened_at_idx, both
 * `(at) where kind = 'opened'`), paged by the unique seq. Returns [[id, count], ...] (JSON-safe).
 */
export function openedQuery(client, table, idCol, sinceIso) {
  return (from, to) => client.from(table).select(`seq, ${idCol}`)
    .eq('kind', 'opened').gte('at', sinceIso).order('seq').range(from, to);
}

async function openedCounts(client, table, idCol, sinceIso) {
  const rows = await pagedOrEmpty(openedQuery(client, table, idCol, sinceIso));
  const m = new Map();
  for (const r of rows) m.set(r[idCol], (m.get(r[idCol]) ?? 0) + 1);
  return [...m.entries()];
}

async function readLastEventAt(client) {
  const { data, error } = await client.from('edge_events').select('at').order('seq', { ascending: false }).limit(1);
  if (error) throw Object.assign(new Error(`opportunities-read last event: ${error.message}`), { code: error.code });
  return data?.[0]?.at ?? null;
}

async function readBinsSummary(client) {
  const { data, error } = await client.from('calibration_bins').select('version, market_count, bins').order('built_at', { ascending: false }).limit(1);
  if (error) {
    if (isMissingTable(error)) return null;
    throw Object.assign(new Error(`opportunities-read bins: ${error.message}`), { code: error.code });
  }
  const r = data?.[0];
  return r ? { version: r.version, marketCount: r.market_count, ...binsSummary(r.bins) } : null;
}

/**
 * @param {any} client supabase-js client (service role)
 * @param {{now?: () => number, log?: (...a: unknown[]) => void}} [opts]
 * @returns {Promise<{edgeRows:any[], calRows:any[], openedEdges:[string, number][], openedCal:[string, number][],
 *   bins:any, lastEventAt:string|null, source:'list'|'fallback', asOf:string}>} JSON-safe; throws on a real DB error
 */
export async function readOpportunitiesData(client, { now = Date.now, log = console.error } = {}) {
  const nowMs = now();
  const since = new Date(nowMs - DAY_MS).toISOString();
  const [edges, cals, openedEdges, openedCal, bins, lastEventAt] = await Promise.all([
    listOrFallback(client, { view: 'edges_list', cols: EDGE_LIST_COLS, table: 'edges_current', oldCols: EDGE_OLD_COLS, mapOld: edgeListRowFromCurrent, log, tableMayBeMissing: false }),
    listOrFallback(client, { view: 'calibration_list', cols: CAL_LIST_COLS, table: 'calibration_current', oldCols: CAL_OLD_COLS, mapOld: calListRowFromCurrent, log, tableMayBeMissing: true }),
    openedCounts(client, 'edge_events', 'edge_id', since),
    openedCounts(client, 'calibration_events', 'signal_id', since),
    readBinsSummary(client),
    readLastEventAt(client),
  ]);
  return {
    edgeRows: edges.rows, calRows: cals.rows, openedEdges, openedCal, bins, lastEventAt,
    source: edges.fallback || cals.fallback ? 'fallback' : 'list', asOf: new Date(nowMs).toISOString(),
  };
}

/** The cached JSON entries -> what buildOpportunities takes (Maps for the opened counts). */
export function hydrateOpportunities(d) {
  return { ...d, openedEdges: new Map(d.openedEdges ?? []), openedCal: new Map(d.openedCal ?? []) };
}

// Next's data cache refuses an entry over 2 MiB (it stores JSON.stringify of the result inside a JSON entry, so the
// size it checks is about the double-encoded length) and then serves every request uncached with only a warning.
export const CACHE_ITEM_LIMIT_BYTES = 2 * 1024 * 1024;
export const CACHE_WARN_BYTES = 1.5 * 1024 * 1024;

/** Approximate size Next checks for this entry; logs loudly when it nears or passes the limit. */
export function checkCacheEntrySize(data, log = console.error) {
  const bytes = JSON.stringify(JSON.stringify(data)).length;
  if (bytes > CACHE_WARN_BYTES) {
    log(`OPPORTUNITIES CACHE ENTRY ${bytes} bytes ${bytes > CACHE_ITEM_LIMIT_BYTES ? 'OVER' : 'near'} the ${CACHE_ITEM_LIMIT_BYTES}-byte data-cache limit${bytes > CACHE_ITEM_LIMIT_BYTES ? ': NOT CACHED, every view reads the DB' : ''}`);
  }
  return bytes;
}
