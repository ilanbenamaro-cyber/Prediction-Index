// lib/edges-store.mjs — edge screener storage (SERVER-ONLY, service-role key).
// Never import into client code. Tables are deny-all RLS (migration 0017); only this module
// (and the cron/screener server paths that call it) read or write them.
//
// writeScan is NOT a single transaction (supabase-js has no multi-statement transactions).
// Order: events -> anchors -> edges_current upsert -> edges_current delete. A crash part-way
// leaves the event log AHEAD of edges_current (over-reports), never edges_current silently
// diverging from the log; the next scan re-diffs against the stale edges_current and re-emits.

import { createClient } from '@supabase/supabase-js';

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

/** Replace the single scan_universe row (id = 1). */
export async function writeUniverse({ structures, fees, events }, client = db()) {
  const { error } = await client.from('scan_universe').upsert({
    id: 1, structures, fees, events, refreshed_at: new Date().toISOString(),
  });
  if (error) fail('writeUniverse', error);
}

/** @returns {Promise<{structures, fees, refreshedAt}|null>} */
export async function readUniverse(client = db()) {
  const { data, error } = await client.from('scan_universe').select('*').eq('id', 1).maybeSingle();
  if (error) fail('readUniverse', error);
  return data ? { structures: data.structures, fees: data.fees, refreshedAt: data.refreshed_at } : null;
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

  // 2. anchors: always from the EARLIEST opened event for the edge (covers orphan events from a
  //    crashed earlier scan). Insert-once, then re-read and throw unless it points at that event
  //    (ignoreDuplicates silently no-ops, gotcha 8).
  const openedIds = diff.opened.map((e) => e.id);
  for (const part of chunks(openedIds, 100)) {
    const { data, error } = await client.from('edge_events').select('seq,edge_id,edge')
      .in('edge_id', part).eq('kind', 'opened').order('seq', { ascending: true });
    if (error) fail('read first opened events', error);
    const first = new Map();
    for (const r of data) if (!first.has(r.edge_id)) first.set(r.edge_id, r);
    const rows = part.map((id) => {
      const ev = first.get(id);
      if (!ev) throw new Error(`edges-store: no opened event found for ${id} after insert`);
      return { edge_id: id, opened_seq: ev.seq, per_share_cost: ev.edge.perShareCost, shares: ev.edge.shares };
    });
    const up = await client.from('edge_anchors').upsert(rows, { onConflict: 'edge_id', ignoreDuplicates: true });
    if (up.error) fail('insert anchors', up.error);
    const back = await client.from('edge_anchors').select('edge_id,opened_seq').in('edge_id', part);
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
