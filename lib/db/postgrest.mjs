// lib/db/postgrest.mjs — PURE PostgREST helpers (PR 3.2, CQ P2-2): the ONE set of "is this schema object
// missing?" predicates and the two pagers (offset and keyset). No env, no client of its own, no supabase-js
// import: the pagers drive a query the caller built. lib/db/service.mjs re-exports all of this.

// ── missing-schema predicates (pure) ─────────────────────────────────────────────────────────────────────────
// PostgREST: PGRST205 table not found, PGRST202 function not found, PGRST204 column not in schema cache.
// Postgres: 42P01 undefined table, 42883 undefined function, 42703 undefined column.
export const MISSING_TABLE_CODES = Object.freeze(['PGRST205', '42P01']);
export const MISSING_FUNCTION_CODES = Object.freeze(['PGRST202', '42883']);
export const MISSING_COLUMN_CODES = Object.freeze(['42703', 'PGRST204']);

const msgOf = (e) => String(e?.message ?? '');

/**
 * A genuinely missing TABLE/VIEW (a missing column or any other error must fail loudly).
 * Without `table`: the code, or the PostgREST/Postgres "relation … does not exist" / "Could not find the table" text.
 * With `table`: the code, or a message naming `table` with "schema cache" / "does not exist".
 * @param {any} e
 * @param {string} [table]
 */
export function isMissingTable(e, table) {
  if (!e) return false;
  if (MISSING_TABLE_CODES.includes(e.code)) return true;
  const msg = msgOf(e);
  if (table) return msg.includes(table) && /schema cache|does not exist/.test(msg);
  return /relation "[^"]+" does not exist|Could not find the table/i.test(msg);
}

/** A missing FUNCTION (an RPC whose migration is not applied). @param {any} e */
export const isMissingFunction = (e) => !!e && (MISSING_FUNCTION_CODES.includes(e.code) || /Could not find the function/i.test(msgOf(e)));

/**
 * A missing COLUMN; with `column`, only when the message names that column (any other missing column fails loudly).
 * @param {any} e
 * @param {string} [column]
 */
export function isMissingColumn(e, column) {
  if (!e || !MISSING_COLUMN_CODES.includes(e.code)) return false;
  return column ? new RegExp(`\\b${column}\\b`).test(msgOf(e)) : true;
}

// ── pagers (no I/O of their own: they drive a caller's query) ────────────────────────────────────────────────
export const PAGE_SIZE = 1000; // PostgREST max-rows (gotcha 13)

/**
 * Read every row through an OFFSET-paged fetcher. The fetcher must use a stable order. Stops on the first short
 * page; throws on any page error (never a partial list), keeping the error code.
 * @param {(from: number, to: number) => PromiseLike<{data: any[] | null, error: {message: string, code?: string} | null}>} fetchPage
 * @param {number} [pageSize]
 */
export async function readAllPages(fetchPage, pageSize = PAGE_SIZE) {
  const out = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) throw Object.assign(new Error(error.message), { code: error.code }); // keep the code for callers
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < pageSize) return out;
  }
}

/**
 * Every row of `table` by KEYSET on `key` (numeric, ascending), `cols` selected; `filter(q)` may add filters.
 * Throws the raw PostgREST error on any page error.
 * @param {any} client
 * @param {string} table
 * @param {string} key
 * @param {string} cols
 * @param {{ filter?: (q: any) => any, pageSize?: number }} [o]
 */
export async function keysetAll(client, table, key, cols, { filter = (q) => q, pageSize = PAGE_SIZE } = {}) {
  const out = [];
  for (let last = null; ;) {
    let q = filter(client.from(table).select(cols));
    if (last != null) q = q.gt(key, last);
    const { data, error } = await q.order(key, { ascending: true }).limit(pageSize);
    if (error) throw error;
    out.push(...data);
    if (data.length < pageSize) return out;
    last = data[data.length - 1][key];
  }
}
