// lib/edges-store.mjs — edge screener storage (SERVER-ONLY, service-role key).
// Never import into client code. Tables are deny-all RLS (migration 0017); only this module
// (and the cron/screener server paths that call it) read or write them.
//
// readCurrent/writeScan delegate to lib/signal-log-store.mjs (the same writer logs calibration signals).

import { createClient } from '@supabase/supabase-js';
import { decodeUniverse } from './universe-codec.mjs';
import { makeSignalLogStore } from './signal-log-store.mjs';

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
let _cache = null; // { version, value: { structures, feeSchedules, cal?, calSuppressed? } }
export function _resetUniverseCache() { _cache = null; }

/** @returns {Promise<{structures, feeSchedules, cal?, calSuppressed?, refreshedAt, cacheHit}|null>} null when no (versioned) universe is stored */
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
  const { structures, feeSchedules, cal, calSuppressed } = decodeUniverse({ chunks: got.map((r) => r.data), sha256: p.sha256 });
  // cal / calSuppressed only when stored
  const value = { structures, feeSchedules, ...(cal ? { cal } : {}), ...(calSuppressed ? { calSuppressed } : {}) };
  _cache = { version: p.version, value };
  return { ...value, refreshedAt: p.refreshed_at, cacheHit: false };
}

// ── current edges + append-only log + insert-once anchors: the shared writer (lib/signal-log-store.mjs) ──
const edgeLog = (client) => makeSignalLogStore({
  client, current: 'edges_current', events: 'edge_events', anchors: 'edge_anchors',
  idCol: 'edge_id', payloadCol: 'edge', loggedCol: 'logged_edge', label: 'edges-store', rpcKind: 'edge',
  anchorRow: (edge) => ({ per_share_cost: edge.perShareCost, shares: edge.shares }),
});

/** @returns {Promise<Map<string, {logged: object, firstSeenAt: string}>>} id -> diff fields of the last logged state */
export async function readCurrent(client = db()) {
  return edgeLog(client).readCurrent();
}

/**
 * Persist one scan. `next` = Map<id,Edge> (the full new current set); `diff` = diffEdges(prev, next); `prev` = the
 * readCurrent() map (re-read when absent). Not atomic — see lib/signal-log-store.mjs for ordering and failure modes.
 */
export async function writeScan({ next, diff, prev }, client = db()) {
  return edgeLog(client).writeScan({ next, diff, prev });
}
