// lib/record-display-store.mjs — signal_score_display storage (SERVER-ONLY, service-role key; migration 0024).
//
// Insert-once (select + insert only for service_role). Every read is a KEYSET page (column > last, order, limit 1000),
// never an offset. A missing display table or record_counts() RPC (0024 not applied) is reported as an error with
// `displayMissing: true`, so callers can degrade (the page falls back to the old read; the scorer skips the display
// write) — loudly, never silently.
import { createClient } from '@supabase/supabase-js';
import { buildDisplay, countsFromRpc, EDGE_DISPLAY_FIELDS, CAL_DISPLAY_FIELDS } from './record-display.mjs';

let _client = null;
function db() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY; // server-only; never NEXT_PUBLIC_
  if (!url || !key) throw new Error('record-display-store: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

export const DISPLAY_TABLE = 'signal_score_display';
export const BACKFILL_LIMIT = 300; // older scores filled per /api/score run (ruling R10)
const PAGE = 1000; // PostgREST max-rows
const CHUNK = 200; // id-list size for .in() filters and insert chunks
const UNIQUE_VIOLATION = '23505';

export const isMissingRelation = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205'
  || /relation "[^"]+" does not exist|Could not find the table/i.test(e.message ?? ''));
export const isMissingFunction = (e) => !!e && (e.code === 'PGRST202' || e.code === '42883'
  || /Could not find the function/i.test(e.message ?? ''));
const wrap = (what, e, extra = {}) => Object.assign(new Error(`record-display-store ${what}: ${e?.message ?? e}`), { code: e?.code, ...extra });

/** Every row of `table` by keyset on `key` (numeric, ascending), `cols` selected; `filter(q)` may add filters. */
export async function keysetAll(client, table, key, cols, { filter = (q) => q } = {}) {
  const out = [];
  for (let last = null; ;) {
    let q = filter(client.from(table).select(cols));
    if (last != null) q = q.gt(key, last);
    const { data, error } = await q.order(key, { ascending: true }).limit(PAGE);
    if (error) throw error;
    out.push(...data);
    if (data.length < PAGE) return out;
    last = data[data.length - 1][key];
  }
}

/** @returns {Promise<Map<number, Record<string, unknown>>>} score_id -> display. Missing table => throws displayMissing. */
export async function readDisplays(client = db()) {
  try {
    const rows = await keysetAll(client, DISPLAY_TABLE, 'score_id', 'score_id, display');
    return new Map(rows.map((r) => [Number(r.score_id), r.display]));
  } catch (e) {
    throw wrap(`read ${DISPLAY_TABLE}`, e, { displayMissing: isMissingRelation(e) });
  }
}

/** score ids that have a display row (score_id only). */
export async function readDisplayIds(client = db()) {
  try {
    return new Set((await keysetAll(client, DISPLAY_TABLE, 'score_id', 'score_id')).map((r) => Number(r.score_id)));
  } catch (e) {
    throw wrap(`read ${DISPLAY_TABLE} ids`, e, { displayMissing: isMissingRelation(e) });
  }
}

/** record_counts() (one row). Missing RPC => throws displayMissing. */
export async function readRecordCounts(client = db()) {
  const { data, error } = await client.rpc('record_counts');
  if (error) throw wrap('record_counts()', error, { displayMissing: isMissingFunction(error) });
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error('record-display-store record_counts(): no row');
  return countsFromRpc(row);
}

/**
 * Insert display rows ({score_id, display}) in chunks of 200. A unique violation (another run wrote the same score's
 * row; the content is deterministic) is retried row by row and skipped. Then every score_id is re-read and must exist
 * (an insert can silently no-op), else throw. @returns {Promise<number>} rows confirmed
 */
export async function insertDisplays(rows, client = db()) {
  if (!rows.length) return 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const { error } = await client.from(DISPLAY_TABLE).insert(part);
    if (!error) continue;
    if (error.code !== UNIQUE_VIOLATION) throw wrap('insert', error, { displayMissing: isMissingRelation(error) });
    for (const r of part) {
      const one = await client.from(DISPLAY_TABLE).insert([r]);
      if (one.error && one.error.code !== UNIQUE_VIOLATION) throw wrap('insert', one.error);
    }
  }
  const want = [...new Set(rows.map((r) => Number(r.score_id)))];
  const got = new Set();
  for (let i = 0; i < want.length; i += CHUNK) {
    const { data, error } = await client.from(DISPLAY_TABLE).select('score_id').in('score_id', want.slice(i, i + CHUNK));
    if (error) throw wrap('confirm', error);
    for (const r of data) got.add(Number(r.score_id));
  }
  const missing = want.filter((id) => !got.has(id));
  if (missing.length) throw new Error(`record-display-store insertDisplays: ${missing.length} row(s) not present after insert: ${missing.slice(0, 10).join(', ')}`);
  return want.length;
}

// Back-fill payload reads: only the display fields, by JSON path. Edges read the first leg's question only.
const EDGE_EVENTS = { events: 'edge_events', col: 'edge', fields: EDGE_DISPLAY_FIELDS, extra: ['p_legq:edge->legs->0->question'] };
const CAL_EVENTS = { events: 'calibration_events', col: 'signal', fields: CAL_DISPLAY_FIELDS, extra: [] };

async function readDisplayPayloads(client, cfg, seqs) {
  const out = new Map();
  const want = [...new Set(seqs)];
  const cols = ['seq', ...cfg.fields.map((f) => `p_${f}:${cfg.col}->${f}`), ...cfg.extra].join(', ');
  for (let i = 0; i < want.length; i += CHUNK) {
    const { data, error } = await client.from(cfg.events).select(cols).in('seq', want.slice(i, i + CHUNK));
    if (error) throw wrap(`read ${cfg.events} display payloads`, error);
    for (const r of data) {
      const p = {};
      for (const f of cfg.fields) if (r[`p_${f}`] != null) p[f] = r[`p_${f}`];
      if (r.p_legq != null) p.legs = [{ question: r.p_legq }];
      out.set(Number(r.seq), p);
    }
  }
  const missing = want.filter((q) => !out.has(q));
  if (missing.length) throw new Error(`record-display-store: ${cfg.events} seq(s) not found for display back-fill: ${missing.slice(0, 5).join(', ')}`);
  return out;
}

/**
 * The READ half of the back-fill (no writes; also used by the egress yardstick): the oldest `limit` score rows without
 * a display row, and the display rows to insert for them. Reads score ids (id only) + display ids, then for the chosen
 * rows their kind/event_seq/legs and the event payload display fields by seq.
 * @param {{limit?:number, skip?:Set<number>}} [opts] skip = score ids just written by this run
 * @returns {Promise<{missing:number, rows:{score_id:number, display:object}[]}>}
 */
export async function planDisplayBackfill({ limit = BACKFILL_LIMIT, skip = new Set() } = {}, client = db()) {
  const [ids, have] = await Promise.all([
    keysetAll(client, 'signal_scores', 'id', 'id').then((rs) => rs.map((r) => Number(r.id))).catch((e) => { throw wrap('read signal_scores ids', e); }),
    readDisplayIds(client),
  ]);
  const lacking = ids.filter((id) => !have.has(id) && !skip.has(id)); // ascending id = oldest first
  const chosen = lacking.slice(0, Math.max(0, limit));
  if (!chosen.length) return { missing: lacking.length, rows: [] };
  const scores = [];
  for (let i = 0; i < chosen.length; i += CHUNK) {
    const { data, error } = await client.from('signal_scores').select('id, kind, event_seq, legs').in('id', chosen.slice(i, i + CHUNK));
    if (error) throw wrap('read signal_scores legs', error);
    scores.push(...data);
  }
  const seqsOf = (kind) => scores.filter((s) => s.kind === kind).map((s) => Number(s.event_seq));
  const [edgeP, calP] = await Promise.all([
    readDisplayPayloads(client, EDGE_EVENTS, seqsOf('edge')),
    readDisplayPayloads(client, CAL_EVENTS, seqsOf('calibration')),
  ]);
  const rows = scores.sort((a, b) => Number(a.id) - Number(b.id)).map((s) => ({
    score_id: Number(s.id),
    display: buildDisplay(s, (s.kind === 'calibration' ? calP : edgeP).get(Number(s.event_seq))),
  }));
  return { missing: lacking.length, rows };
}

/** Plan + insert. @returns {Promise<{missing:number, filled:number}>} missing = before this fill */
export async function backfillDisplays(opts = {}, client = db()) {
  const plan = await planDisplayBackfill(opts, client);
  const filled = await insertDisplays(plan.rows, client);
  return { missing: plan.missing, filled };
}
