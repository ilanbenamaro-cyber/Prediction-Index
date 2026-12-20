// lib/opportunities-list-read.mjs — the Opportunities list read, client injected (SERVER code; lib/opportunities-read.mjs
// wraps it with the service-role client and the 30 s data cache). No 'server-only' import so node --test and the
// read-only egress yardstick can drive it with their own client.
//
// List views (migration 0023, narrowed by 0027): edges_list / calibration_list are the current tables reduced to the
// fields the list renders (EDGE_KEYS / LEG_KEYS / SIGNAL_KEYS / BIN_KEYS below; never booksUsed, tokens, fee info…);
// the list reads 0027's `packed` column (the same fields as compact key-less tuples, see packObj) and the per-leg
// best ask precomputed as edges_list.leg_asks. RPCs (0027): opened_counts(p_since) is the 24 h
// `opened` count per CURRENT id (grouped in SQL on 0023's partial indexes), calibration_bins_summary() the latest
// bins' version, market count and status counts (never the bins JSON). Every row is projected in JS too (projectEdge /
// projectSignal, the twins of the 0027 views), so the cached entry is the same whichever migrations are applied.
// Degrade rules (deploy-order safety), each logged loudly as OPPORTUNITIES FALLBACK:
//  - the packed column missing (0023 applied, 0027 not: 42703) -> the views' payload objects, projected in JS;
//  - a list view missing (0023 not applied) -> the old *_current read, booksUsed reduced to leg_asks in JS;
//  - an RPC missing (0027 not applied: PGRST202 / 42883) -> the old reads (opened event rows counted in JS; the
//    full bins row summarised in JS);
//  - calibration tables missing (calibration migration not applied) -> no statistical signals (unchanged);
//  - the close-grace column missing (0028 not applied: 42703 on absent_scans) -> no row is marked absent (the scan then
//    closes on the first miss anyway);
//  - any other error throws (the page renders ErrorState with a ref).
// The result is plain JSON (no Map): Next's data cache serializes it with JSON.stringify.
import { readAllPages, isMissingTable, isMissingColumn, isMissingFunction } from './db/postgrest.mjs';
import { binsSummary } from './opportunities-format.mjs';

export const DAY_MS = 86_400_000;
// What the list reads (0027): the packed payload, never the row id / updated_at (edge.id / signal.id are rendered).
export const EDGE_LIST_COLS = 'packed, leg_asks, first_seen_at';
export const CAL_LIST_COLS = 'packed, first_seen_at';
// 0023 only (no packed column yet): the payload object, projected in JS.
export const EDGE_LIST_COLS_0023 = 'edge, leg_asks, first_seen_at';
export const CAL_LIST_COLS_0023 = 'signal, first_seen_at';

// The payload fields lib/opportunities-format.mjs edgeItem / calItem read (and the screener helpers they call:
// legLabels / tradeText / eventTitle read legs[].question and legs[].side). Migration 0027's views project exactly
// these keys; a key added here must be added there too (test/home-read-rpcs.test.js pins the two lists equal).
export const EDGE_KEYS = Object.freeze([
  'id',
  'family',
  'eventTitle',
  'eventSlug',
  'legs',
  'net',
  'netPerShare',
  'shares',
  'perShareCost',
  'daysToResolution',
  'annualized',
  'tradable',
  'computedAt',
  'reason',
]);
export const LEG_KEYS = Object.freeze(['side', 'question', 'slug']);
export const SIGNAL_KEYS = Object.freeze([
  'id',
  'marketId',
  'question',
  'groupItemTitle',
  'eventTitle',
  'eventSlug',
  'slug',
  'side',
  'ask',
  'bin',
  'binKey',
  'binsVersion',
  'evPerShare',
  'shares',
  'perShareCost',
  'daysToEnd',
  'tradable',
  'computedAt',
  'reason',
]);
export const BIN_KEYS = Object.freeze(['rate', 'lo', 'hi', 'n']);
const EDGE_OLD_COLS = 'id, edge, first_seen_at, updated_at';
const CAL_OLD_COLS = 'id, signal, first_seen_at, updated_at';

// Only a genuinely missing TABLE/VIEW degrades; a missing column or any other error must fail loudly.
export { isMissingTable };
// 0023's views without 0027's packed column: 42703 naming that column (any other missing column fails loudly).
export const isMissingPacked = (e) => isMissingColumn(e, 'packed');
// Likewise only a missing FUNCTION (0027 not applied) degrades to the old reads.
export const isMissingRpc = isMissingFunction;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** The keys of `obj` that are in `keys` and present (a present JSON null stays); non-objects pass through. */
function pick(obj, keys) {
  if (!isObj(obj)) return obj;
  const out = {};
  for (const k of keys) if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
  return out;
}

/** JS twin of 0027's edges_list.edge projection: EDGE_KEYS, and LEG_KEYS of each leg object. */
export function projectEdge(e) {
  if (!isObj(e)) return e;
  const out = pick(e, EDGE_KEYS);
  if (Array.isArray(out.legs)) out.legs = out.legs.map((l) => pick(l, LEG_KEYS));
  return out;
}

/** JS twin of 0027's calibration_list.signal projection: SIGNAL_KEYS, and BIN_KEYS of the bin object. */
export function projectSignal(s) {
  if (!isObj(s)) return s;
  const out = pick(s, SIGNAL_KEYS);
  if (isObj(out.bin)) out.bin = pick(out.bin, BIN_KEYS);
  return out;
}

// Packed form (0027's `packed` column, JSON produced by array_to_json: compact, no key names). An OBJECT becomes the
// tuple [mask, v1, …, vN] over its key list: bit i of mask set = key i absent (its slot holds null), so a present JSON
// null and an absent key stay distinct. edge: EDGE_KEYS with legs as an array of LEG_KEYS tuples; signal: SIGNAL_KEYS
// with bin as a BIN_KEYS tuple. Any non-object value (null, a scalar) is left as it is. Writers only store objects at
// these places, so an array there is outside the contract (it would read back as a tuple).
function packObj(obj, keys, enc = {}) {
  if (!isObj(obj)) return obj;
  let mask = 0;
  const vals = keys.map((k, i) => {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) {
      mask += 2 ** i;
      return null;
    }
    return enc[k] ? enc[k](obj[k]) : obj[k];
  });
  return [mask, ...vals];
}
function unpackObj(t, keys, dec = {}) {
  if (!Array.isArray(t)) return t;
  const mask = Number(t[0]) || 0;
  const out = {};
  keys.forEach((k, i) => {
    if (Math.floor(mask / 2 ** i) % 2 === 1) return;
    out[k] = dec[k] ? dec[k](t[i + 1]) : t[i + 1];
  });
  return out;
}
const packLegs = (legs) => (Array.isArray(legs) ? legs.map((l) => packObj(l, LEG_KEYS)) : legs);
const unpackLegs = (legs) => (Array.isArray(legs) ? legs.map((l) => unpackObj(l, LEG_KEYS)) : legs);
const packBin = (b) => packObj(b, BIN_KEYS);
const unpackBin = (b) => unpackObj(b, BIN_KEYS);

/** JS twin of 0027's edges_list.packed (from a FULL edge: the projection is implied by the key lists). */
export const packEdge = (e) => packObj(e, EDGE_KEYS, { legs: packLegs });
/** JS twin of 0027's calibration_list.packed. */
export const packSignal = (s) => packObj(s, SIGNAL_KEYS, { bin: packBin });
/** packed -> the projected edge (projectEdge of the source); unpackEdge(packEdge(e)) deep-equals projectEdge(e). */
export const unpackEdge = (t) => unpackObj(t, EDGE_KEYS, { legs: unpackLegs });
/** packed -> the projected signal. */
export const unpackSignal = (t) => unpackObj(t, SIGNAL_KEYS, { bin: unpackBin });

/** JS twin of the edges_list.leg_asks projection: booksUsed[i][0].price per leg (null for an empty ladder). */
export function legAsksFromBooks(booksUsed) {
  if (!Array.isArray(booksUsed)) return null;
  return booksUsed.map((b) => (Array.isArray(b) ? (b[0]?.price ?? null) : null));
}

/** An edges_current row -> the edges_list row the list selects (EDGE_LIST_COLS; edge projected as in 0027). */
export function edgeListRowFromCurrent(r) {
  return { edge: projectEdge(r.edge), leg_asks: legAsksFromBooks(r.edge?.booksUsed), first_seen_at: r.first_seen_at, ...resolutionFields(r.edge) };
}

/** A calibration_current row -> the calibration_list row the list selects (CAL_LIST_COLS; signal projected). */
export function calListRowFromCurrent(r) {
  return { signal: projectSignal(r.signal), first_seen_at: r.first_seen_at, ...resolutionFields(r.signal) };
}

/** List-view rows -> the projected row: from 0027's packed column, or from 0023's payload object. */
const edgeRowPacked = (r) => ({ edge: unpackEdge(r.packed), leg_asks: r.leg_asks ?? null, first_seen_at: r.first_seen_at });
const calRowPacked = (r) => ({ signal: unpackSignal(r.packed), first_seen_at: r.first_seen_at });
const edgeRow0023 = (r) => ({ edge: projectEdge(r.edge), leg_asks: r.leg_asks ?? null, first_seen_at: r.first_seen_at });
const calRow0023 = (r) => ({ signal: projectSignal(r.signal), first_seen_at: r.first_seen_at });

async function pagedOrEmpty(build) {
  try {
    return await readAllPages(build);
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

/** Read `view`'s packed column; without it (0023 only) the payload column; without the view, `table` (all loud). */
async function listOrFallback(client, { view, cols, mapNew, cols0023, map0023, table, oldCols, mapOld, log, tableMayBeMissing }) {
  const page = (c) => (from, to) => client.from(view).select(c).order('id').range(from, to);
  try {
    return { rows: (await readAllPages(page(cols))).map(mapNew), fallback: false };
  } catch (e0) {
    let e = e0;
    if (isMissingPacked(e)) {
      log(`OPPORTUNITIES FALLBACK: ${view}.packed missing (${e.code}); reading ${view} payload objects — apply migration 0027`);
      try {
        return { rows: (await readAllPages(page(cols0023))).map(map0023), fallback: true };
      } catch (e1) {
        e = e1;
      }
    }
    if (!isMissingTable(e)) throw e;
    log(`OPPORTUNITIES FALLBACK: view ${view} missing (${e.code ?? 'no code'}); reading ${table} with booksUsed — apply migration 0023`);
    const read = (from, to) => client.from(table).select(oldCols).order('id').range(from, to);
    const rows = tableMayBeMissing ? await pagedOrEmpty(read) : await readAllPages(read);
    return { rows: rows.map(mapOld), fallback: true };
  }
}

/**
 * The PRE-0027 opened read (fallback only): `kind = 'opened' and at >= since` (0023's partial indexes
 * edge_events_opened_at_idx / calibration_events_opened_at_idx, both `(at) where kind = 'opened'`), paged by seq.
 */
export function openedQuery(client, table, idCol, sinceIso) {
  return (from, to) => client.from(table).select(`seq, ${idCol}`).eq('kind', 'opened').gte('at', sinceIso).order('seq').range(from, to);
}

async function openedCountsOld(client, table, idCol, sinceIso) {
  const rows = await pagedOrEmpty(openedQuery(client, table, idCol, sinceIso));
  const m = new Map();
  for (const r of rows) m.set(r[idCol], (m.get(r[idCol]) ?? 0) + 1);
  return m;
}

// Close grace (plan R2, 0028): ids currently missing from the last scan(s). Only rows with absent_scans > 0 come back
// (normally a handful), so the list views stay unchanged; each listed row gets `absent_scans` (format layer: untradable,
// "missing at last scan").
export const isMissingAbsentCol = (e) => isMissingColumn(e, 'absent_scans');
async function readAbsent(client, table, log) {
  try {
    const rows = await readAllPages((from, to) => client.from(table).select('id, absent_scans').gt('absent_scans', 0).order('id').range(from, to));
    return { ids: new Map(rows.map((r) => [r.id, Number(r.absent_scans)])), fallback: false };
  } catch (e) {
    if (isMissingTable(e)) return { ids: new Map(), fallback: false };
    if (!isMissingAbsentCol(e)) throw e;
    log(`OPPORTUNITIES FALLBACK: ${table}.absent_scans missing (${e.code}); no row marked "missing at last scan" — apply migration 0028`);
    return { ids: new Map(), fallback: true };
  }
}
const markAbsent = (rows, idOf, ids) => (ids.size ? rows.map((r) => (ids.has(idOf(r)) ? { ...r, absent_scans: ids.get(idOf(r)) } : r)) : rows);

// UMA resolution flags (PR 6.4, core/edges/resolution.js): like absent_scans, only the rows whose payload carries
// `resolution` come back (a handful: the whole open universe had 87 flagged markets in the 2026-12-19 survey), so the
// 0027 list views and their packed tuples stay unchanged and no migration is needed. Edges also bring their legs (for
// the per-leg flag); each listed row gets `resolution` (edge: the worst leg flag; signal: 'proposed') and, for edges,
// `leg_resolution` (per leg, null where not flagged). A missing table reads as no flags; any other error throws.
const flagOf = (v) => (v === 'proposed' || v === 'disputed' ? v : null);
/** The row fields a flagged payload adds to its list row ({} when not flagged). @param {any} payload */
export function resolutionFields(payload) {
  const resolution = flagOf(payload?.resolution);
  if (!resolution) return {};
  const legs = Array.isArray(payload?.legs) ? payload.legs : null;
  return { resolution, ...(legs ? { leg_resolution: legs.map((l) => flagOf(l?.resolution)) } : {}) };
}
export function resolutionQuery(client, table, col, withLegs) {
  return (from, to) =>
    client
      .from(table)
      .select(withLegs ? `id, resolution:${col}->resolution, legs:${col}->legs` : `id, resolution:${col}->resolution`)
      .not(`${col}->>resolution`, 'is', null)
      .order('id')
      .range(from, to);
}
async function readResolution(client, table, col, withLegs) {
  const rows = await pagedOrEmpty(resolutionQuery(client, table, col, withLegs));
  const flags = new Map();
  for (const r of rows) {
    const f = resolutionFields(r);
    if (f.resolution) flags.set(r.id, f);
  }
  return flags;
}
const markResolution = (rows, idOf, flags) => (flags.size ? rows.map((r) => (flags.has(idOf(r)) ? { ...r, ...flags.get(idOf(r)) } : r)) : rows);

export const OPENED_RPC = 'opened_counts';
export const BINS_RPC = 'calibration_bins_summary';

/** One page of opened_counts(p_since): rows (kind 'edge' | 'calibration', id, n), stable order for paging. */
export function openedRpcQuery(client, sinceIso) {
  return (from, to) => client.rpc(OPENED_RPC, { p_since: sinceIso }).order('kind').order('id').range(from, to);
}

/** Opened counts per id since `sinceIso`: { edges: Map, cal: Map, fallback }. RPC first; old reads when it is missing. */
async function readOpenedCounts(client, sinceIso, log) {
  try {
    const rows = await readAllPages(openedRpcQuery(client, sinceIso));
    const edges = new Map();
    const cal = new Map();
    for (const r of rows) (r.kind === 'edge' ? edges : r.kind === 'calibration' ? cal : null)?.set(r.id, Number(r.n));
    return { edges, cal, fallback: false };
  } catch (e) {
    if (!isMissingRpc(e)) throw e;
    log(`OPPORTUNITIES FALLBACK: rpc ${OPENED_RPC} missing (${e.code ?? 'no code'}); reading opened event rows — apply migration 0027`);
    const [edges, cal] = await Promise.all([
      openedCountsOld(client, 'edge_events', 'edge_id', sinceIso),
      openedCountsOld(client, 'calibration_events', 'signal_id', sinceIso),
    ]);
    return { edges, cal, fallback: true };
  }
}

async function readLastEventAt(client) {
  const { data, error } = await client.from('edge_events').select('at').order('seq', { ascending: false }).limit(1);
  if (error) throw Object.assign(new Error(`opportunities-read last event: ${error.message}`), { code: error.code });
  return data?.[0]?.at ?? null;
}

const binsError = (error) => Object.assign(new Error(`opportunities-read bins: ${error.message}`), { code: error.code });

/** The bins card: { version, marketCount, live, collecting, unconfirmed } | null. RPC first; old full read when missing. */
async function readBinsSummary(client, log) {
  const rpc = await client.rpc(BINS_RPC);
  if (!rpc.error) {
    const r = rpc.data?.[0];
    return {
      bins: r
        ? { version: r.version, marketCount: r.market_count, live: Number(r.live), collecting: Number(r.collecting), unconfirmed: Number(r.unconfirmed) }
        : null,
      fallback: false,
    };
  }
  if (!isMissingRpc(rpc.error)) throw binsError(rpc.error);
  log(`OPPORTUNITIES FALLBACK: rpc ${BINS_RPC} missing (${rpc.error.code ?? 'no code'}); reading the full calibration_bins row — apply migration 0027`);
  const { data, error } = await client.from('calibration_bins').select('version, market_count, bins').order('built_at', { ascending: false }).limit(1);
  if (error) {
    if (isMissingTable(error)) return { bins: null, fallback: true };
    throw binsError(error);
  }
  const r = data?.[0];
  return { bins: r ? { version: r.version, marketCount: r.market_count, ...binsSummary(r.bins) } : null, fallback: true };
}

/** Only the counts of listed ids (the RPC returns no others; the fallback's extra ids are dropped the same way). */
/** @returns {[string, number][]} */
function countsFor(rows, idOf, counts) {
  /** @type {[string, number][]} */
  const out = [];
  for (const r of rows) {
    const id = idOf(r);
    if (id != null && counts.has(id)) out.push([id, counts.get(id)]);
  }
  return out;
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
  const [edges, cals, opened, bins, lastEventAt, absE, absC, resE, resC] = await Promise.all([
    listOrFallback(client, {
      view: 'edges_list',
      cols: EDGE_LIST_COLS,
      mapNew: edgeRowPacked,
      cols0023: EDGE_LIST_COLS_0023,
      map0023: edgeRow0023,
      table: 'edges_current',
      oldCols: EDGE_OLD_COLS,
      mapOld: edgeListRowFromCurrent,
      log,
      tableMayBeMissing: false,
    }),
    listOrFallback(client, {
      view: 'calibration_list',
      cols: CAL_LIST_COLS,
      mapNew: calRowPacked,
      cols0023: CAL_LIST_COLS_0023,
      map0023: calRow0023,
      table: 'calibration_current',
      oldCols: CAL_OLD_COLS,
      mapOld: calListRowFromCurrent,
      log,
      tableMayBeMissing: true,
    }),
    readOpenedCounts(client, since, log),
    readBinsSummary(client, log),
    readLastEventAt(client),
    readAbsent(client, 'edges_current', log),
    readAbsent(client, 'calibration_current', log),
    readResolution(client, 'edges_current', 'edge', true),
    readResolution(client, 'calibration_current', 'signal', false),
  ]);
  const fallback = edges.fallback || cals.fallback || opened.fallback || bins.fallback || absE.fallback || absC.fallback;
  return {
    edgeRows: markResolution(
      markAbsent(edges.rows, (r) => r.edge?.id, absE.ids),
      (r) => r.edge?.id,
      resE,
    ),
    calRows: markResolution(
      markAbsent(cals.rows, (r) => r.signal?.id, absC.ids),
      (r) => r.signal?.id,
      resC,
    ),
    openedEdges: countsFor(edges.rows, (r) => r.edge?.id, opened.edges),
    openedCal: countsFor(cals.rows, (r) => r.signal?.id, opened.cal),
    bins: bins.bins,
    lastEventAt,
    source: fallback ? 'fallback' : 'list',
    asOf: new Date(nowMs).toISOString(),
  };
}

// ── Card sparklines (PR 5.3) ──
export const SPARK_EVENTS_PER_EDGE = 48;
/** One edge's logged net per share, newest first: only `at` and the one JSON field (never the books). */
export function edgeSpellQuery(client, id) {
  return client.from('edge_events').select('at, nps:edge->netPerShare').eq('edge_id', id).order('seq', { ascending: false }).limit(SPARK_EVENTS_PER_EDGE);
}

/**
 * The logged net-per-share points of a few edges (the guaranteed cards): { [id]: [{ at, nps }] }. One indexed read
 * per id (edge_events by edge_id, seq: the same path the edge page reads), at most SPARK_EVENTS_PER_EDGE rows each.
 * A missing table reads as no points; any other error throws (the page then renders the cards without sparklines).
 * @param {any} client @param {string[]} ids @returns {Promise<Record<string, {at: string, nps: unknown}[]>>}
 */
export async function readEdgeSpells(client, ids) {
  const list = [...new Set((ids ?? []).filter((x) => typeof x === 'string' && /^[0-9a-f]{16}$/.test(x)))];
  /** @type {Record<string, {at: string, nps: unknown}[]>} */
  const out = {};
  const res = await Promise.all(list.map((id) => edgeSpellQuery(client, id)));
  res.forEach(({ data, error }, i) => {
    if (error) {
      if (isMissingTable(error)) return;
      throw Object.assign(new Error(`opportunities-read spells: ${error.message}`), { code: error.code });
    }
    out[list[i]] = (data ?? []).map((r) => ({ at: r.at, nps: r.nps }));
  });
  return out;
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
    log(
      `OPPORTUNITIES CACHE ENTRY ${bytes} bytes ${bytes > CACHE_ITEM_LIMIT_BYTES ? 'OVER' : 'near'} the ${CACHE_ITEM_LIMIT_BYTES}-byte data-cache limit${bytes > CACHE_ITEM_LIMIT_BYTES ? ': NOT CACHED, every view reads the DB' : ''}`,
    );
  }
  return bytes;
}
