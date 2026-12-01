// lib/edges-store.mjs — edge screener storage (SERVER-ONLY, service-role key).
// Never import into client code. Tables are deny-all RLS (migration 0017); only this module
// (and the cron/screener server paths that call it) read or write them.
//
// writeScan is NOT a single transaction (supabase-js has no multi-statement transactions).
// Order: events -> anchors -> edges_current upsert -> edges_current delete. A crash part-way
// leaves the event log AHEAD of edges_current (over-reports), never edges_current silently
// diverging from the log; the next scan re-diffs against the stale edges_current and re-emits.

import { createClient } from '@supabase/supabase-js';
import { decodeUniverse } from './universe-codec.mjs';

let _client = null;
function db() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY; // server-only; never NEXT_PUBLIC_
  if (!url || !key) throw new Error('edges-store: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  _client = createClient(url, key, { auth: { persistSession: false } });
  return _client;
}

const CHUNK = 200;
const chunks = (arr, n = CHUNK) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};
const fail = (what, error) => { throw new Error(`edges-store ${what}: ${error.message}`); };

// ── universe: chunked + versioned (migration 0018) ─────────────────────────────────────────────
// One 39 MB jsonb row made Supabase answer 520, so the universe is stored as gzip+base64 chunks
// (lib/universe-codec.mjs) keyed by content version; scan_universe (id = 1) is just the pointer.
const CHUNK_BATCH = 5; // rows per request (~4.5 MB)

/**
 * Write order: (1) insert every chunk of the new version, (2) confirm they are all there,
 * (3) flip the pointer, (4) re-read the pointer, (5) delete chunks of every version except the new and the immediately previous one.
 * Failure before (3) leaves the old universe fully intact (orphan new chunks are removed by the next
 * successful write); failure at (5) leaves harmless orphans and is reported, not thrown (new universe is live).
 * @param {{version:string, sha256:string, chunks:string[], gzBytes:number}} enc
 * @param {{events:number}} meta
 * @returns {Promise<{cleanupError?: string}>}
 */
export async function writeUniverse(enc, { events }, client = db()) {
  const rows = enc.chunks.map((data, idx) => ({ version: enc.version, idx, data }));
  for (const part of chunks(rows, CHUNK_BATCH)) {
    const { error } = await client.from('scan_universe_chunks').upsert(part, { onConflict: 'version,idx' });
    if (error) fail('writeUniverse chunks', error);
  }
  const have = await client.from('scan_universe_chunks').select('idx').eq('version', enc.version);
  if (have.error) fail('writeUniverse confirm chunks', have.error);
  if (have.data.length !== enc.chunks.length) {
    throw new Error(`edges-store writeUniverse: ${have.data.length}/${enc.chunks.length} chunks present for ${enc.version} after insert`);
  }

  // previous live version: its chunks are KEPT after the flip (a scan that read the old pointer may still be
  // fetching them; also protects overlapping refreshes). Read before the flip; failure here is pre-flip, safe.
  const prevRead = await client.from('scan_universe').select('version').eq('id', 1).maybeSingle();
  if (prevRead.error) fail('writeUniverse read previous pointer', prevRead.error);
  const prevVersion = prevRead.data?.version ?? null;

  const ptr = await client.from('scan_universe').upsert({
    id: 1, version: enc.version, sha256: enc.sha256, chunk_count: enc.chunks.length, gz_bytes: enc.gzBytes,
    events, refreshed_at: new Date().toISOString(), structures: null, fees: null,
  }, { onConflict: 'id' });
  if (ptr.error) fail('writeUniverse pointer', ptr.error);
  const back = await client.from('scan_universe').select('version,chunk_count').eq('id', 1).maybeSingle();
  if (back.error) fail('writeUniverse confirm pointer', back.error);
  if (back.data?.version !== enc.version || back.data?.chunk_count !== enc.chunks.length) {
    throw new Error(`edges-store writeUniverse: pointer reads ${back.data?.version ?? 'nothing'}, expected ${enc.version}`);
  }

  let del = client.from('scan_universe_chunks').delete().neq('version', enc.version);
  if (prevVersion) del = del.neq('version', prevVersion);
  del = await del;
  return del.error ? { cleanupError: del.error.message } : {};
}

// Module-level cache: warm lambdas skip the multi-MB chunk fetch while the version is unchanged.
let _cache = null; // { version, value: { structures, feeSchedules } }
export function _resetUniverseCache() { _cache = null; }

/** @returns {Promise<{structures, feeSchedules, refreshedAt, cacheHit}|null>} null when no (versioned) universe is stored */
export async function readUniverse(client = db()) {
  const { data: p, error } = await client.from('scan_universe')
    .select('version,sha256,chunk_count,refreshed_at').eq('id', 1).maybeSingle();
  if (error) fail('readUniverse', error);
  if (!p) return null;
  if (!p.version) {
    console.warn('[universe] pointer has no version — no universe written since migration 0018');
    return null;
  }
  if (_cache && _cache.version === p.version) return { ..._cache.value, refreshedAt: p.refreshed_at, cacheHit: true };

  const got = [];
  for (let from = 0; from < p.chunk_count; from += CHUNK_BATCH) {
    const { data, error: e } = await client.from('scan_universe_chunks').select('idx,data')
      .eq('version', p.version).order('idx', { ascending: true }).range(from, from + CHUNK_BATCH - 1);
    if (e) fail('readUniverse chunks', e);
    got.push(...data);
  }
  if (got.length !== p.chunk_count || got.some((r, i) => r.idx !== i)) {
    throw new Error(`edges-store readUniverse: chunk count mismatch for ${p.version} (got ${got.length}, pointer says ${p.chunk_count})`);
  }
  const { structures, feeSchedules } = decodeUniverse({ chunks: got.map((r) => r.data), sha256: p.sha256 });
  _cache = { version: p.version, value: { structures, feeSchedules } };
  return { structures, feeSchedules, refreshedAt: p.refreshed_at, cacheHit: false };
}

/** @returns {Promise<Map<string, {edge: object, logged: object}>>} id -> latest scan + last logged state */
export async function readCurrent(client = db()) {
  const out = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client.from('edges_current').select('id,edge,logged_edge').order('id').range(from, from + 999);
    if (error) fail('readCurrent', error);
    for (const r of data) out.set(r.id, { edge: r.edge, logged: r.logged_edge });
    if (data.length < 1000) return out;
  }
}

const eventRow = (kind, edge, at) => ({
  edge_id: edge.id, kind, at, edge, books: edge.booksUsed ?? null, books_sha256: edge.booksSha256 ?? null,
});

const hasBooks = (e) => {
  const b = e.booksUsed;
  return b != null && (Array.isArray(b) ? b.length > 0 : Object.keys(b).length > 0);
};

/**
 * Persist one scan. `next` = Map<id,Edge> (the full new current set); `diff` = diffEdges(prev, next).
 * Not atomic — see header for ordering and failure modes.
 */
export async function writeScan({ next, diff }, client = db()) {
  const at = new Date().toISOString();

  // never write a book-less opened/closed event (a closed event carries the last LOGGED books)
  for (const [kind, list] of [['opened', diff.opened], ['closed', diff.closed]]) {
    for (const e of list) if (!hasBooks(e)) throw new Error(`edges-store: ${kind} event for ${e.id} has no books`);
  }

  // 1. events
  const insertEvents = async (rows) => {
    for (const part of chunks(rows)) {
      const { error } = await client.from('edge_events').insert(part);
      if (error) fail('insert events', error);
    }
  };
  await insertEvents([
    ...diff.opened.map((e) => eventRow('opened', e, at)),
    ...diff.resized.map((e) => eventRow('resized', e, at)),
    ...diff.closed.map((e) => eventRow('closed', e, at)),
  ]);

  // 2. anchors (insert-once). Only ids with NO anchor yet are looked up; a re-opened edge keeps its
  //    first anchor. For each, the EARLIEST opened event (covers orphan events from a crashed earlier
  //    scan) is read with a bounded per-id query (limit 1) — an unbounded .in() read hits PostgREST's
  //    1000-row cap once old ids accumulate opened events. Then re-read and throw unless the anchor
  //    points at that event (ignoreDuplicates silently no-ops, gotcha 8).
  const openedIds = [...new Set(diff.opened.map((e) => e.id))];
  for (const part of chunks(openedIds, 100)) {
    const pre = await client.from('edge_anchors').select('edge_id').in('edge_id', part);
    if (pre.error) fail('read existing anchors', pre.error);
    const anchored = new Set(pre.data.map((r) => r.edge_id));
    const need = part.filter((id) => !anchored.has(id));
    if (!need.length) continue;
    const rows = [];
    for (const group of chunks(need, 10)) {
      const firsts = await Promise.all(group.map(async (id) => {
        const { data, error } = await client.from('edge_events').select('seq,edge_id,edge')
          .eq('edge_id', id).eq('kind', 'opened').order('seq', { ascending: true }).limit(1);
        if (error) fail('read first opened event', error);
        const ev = data?.[0];
        if (!ev) throw new Error(`edges-store: no opened event found for ${id} after insert`);
        return { edge_id: id, opened_seq: ev.seq, per_share_cost: ev.edge.perShareCost, shares: ev.edge.shares };
      }));
      rows.push(...firsts);
    }
    const up = await client.from('edge_anchors').upsert(rows, { onConflict: 'edge_id', ignoreDuplicates: true });
    if (up.error) fail('insert anchors', up.error);
    const back = await client.from('edge_anchors').select('edge_id,opened_seq').in('edge_id', need);
    if (back.error) fail('confirm anchors', back.error);
    const have = new Map(back.data.map((r) => [r.edge_id, Number(r.opened_seq)]));
    for (const r of rows) {
      if (have.get(r.edge_id) !== Number(r.opened_seq)) {
        throw new Error(`edges-store: anchor for ${r.edge_id} is ${have.get(r.edge_id)}, expected first opened seq ${r.opened_seq}`);
      }
    }
  }

  // 3. edges_current: upsert next (keep first_seen_at; logged_edge = edge on opened/resized, else carried),
  //    then delete ids not in next
  const existing = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client.from('edges_current').select('id,first_seen_at,logged_edge').order('id').range(from, from + 999);
    if (error) fail('read existing', error);
    for (const r of data) existing.set(r.id, r);
    if (data.length < 1000) break;
  }
  const relog = new Set([...diff.opened, ...diff.resized].map((e) => e.id));
  const rows = [...next].map(([id, edge]) => ({
    id, edge,
    logged_edge: relog.has(id) || !existing.has(id) ? edge : existing.get(id).logged_edge,
    first_seen_at: existing.get(id)?.first_seen_at ?? at,
    updated_at: at,
  }));
  for (const part of chunks(rows)) {
    const { error } = await client.from('edges_current').upsert(part, { onConflict: 'id' });
    if (error) fail('upsert edges_current', error);
  }
  const gone = [...existing.keys()].filter((id) => !next.has(id));
  for (const part of chunks(gone, 100)) {
    const { error } = await client.from('edges_current').delete().in('id', part);
    if (error) fail('delete edges_current', error);
  }
}
