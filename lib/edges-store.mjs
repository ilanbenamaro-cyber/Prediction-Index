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

/** @returns {Promise<Map<string, object>>} id -> Edge */
export async function readCurrent(client = db()) {
  const out = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client.from('edges_current').select('id,edge').order('id').range(from, from + 999);
    if (error) fail('readCurrent', error);
    for (const r of data) out.set(r.id, r.edge);
    if (data.length < 1000) return out;
  }
}

const eventRow = (kind, edge, at) => ({
  edge_id: edge.id, kind, at, edge, books: edge.booksUsed ?? null, books_sha256: edge.booksSha256 ?? null,
});

/**
 * Persist one scan. `next` = Map<id,Edge> (the full new current set); `diff` = diffEdges(prev, next).
 * Not atomic — see header for ordering and failure modes.
 */
export async function writeScan({ next, diff }, client = db()) {
  const at = new Date().toISOString();

  // 1. events (opened first so we can read back their seqs for anchors)
  const insertEvents = async (rows) => {
    const got = [];
    for (const part of chunks(rows)) {
      const { data, error } = await client.from('edge_events').insert(part).select('seq,edge_id,kind');
      if (error) fail('insert events', error);
      got.push(...data);
    }
    return got;
  };
  const openedEvents = await insertEvents(diff.opened.map((e) => eventRow('opened', e, at)));
  await insertEvents([
    ...diff.resized.map((e) => eventRow('resized', e, at)),
    ...diff.closed.map((e) => eventRow('closed', e, at)),
  ]);

  // 2. anchors for opened: insert-once. ignoreDuplicates silently no-ops (gotcha 8), so re-read.
  if (openedEvents.length) {
    const byId = new Map(diff.opened.map((e) => [e.id, e]));
    const seqOf = new Map(openedEvents.map((ev) => [ev.edge_id, ev.seq]));
    const rows = openedEvents.map((ev) => ({
      edge_id: ev.edge_id, opened_seq: ev.seq,
      per_share_cost: byId.get(ev.edge_id).perShareCost, shares: byId.get(ev.edge_id).shares,
    }));
    for (const part of chunks(rows)) {
      const { error } = await client.from('edge_anchors').upsert(part, { onConflict: 'edge_id', ignoreDuplicates: true });
      if (error) fail('insert anchors', error);
    }
    for (const part of chunks(rows.map((r) => r.edge_id))) {
      const { data, error } = await client.from('edge_anchors').select('edge_id,opened_seq').in('edge_id', part);
      if (error) fail('confirm anchors', error);
      const have = new Map(data.map((r) => [r.edge_id, Number(r.opened_seq)]));
      for (const id of part) {
        // present with our seq, or a pre-existing anchor from an earlier open (insert-once keeps it)
        if (!have.has(id) || have.get(id) > Number(seqOf.get(id))) {
          throw new Error(`edges-store: anchor for ${id} missing after insert (silent no-op?)`);
        }
      }
    }
  }

  // 3. edges_current: upsert next (keep first_seen_at of existing rows), then delete ids not in next
  const existing = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client.from('edges_current').select('id,first_seen_at').order('id').range(from, from + 999);
    if (error) fail('read existing', error);
    for (const r of data) existing.set(r.id, r.first_seen_at);
    if (data.length < 1000) break;
  }
  const rows = [...next].map(([id, edge]) => ({ id, edge, first_seen_at: existing.get(id) ?? at, updated_at: at }));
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
