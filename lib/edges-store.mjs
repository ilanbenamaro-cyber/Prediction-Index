// lib/edges-store.mjs — edge screener storage (SERVER-ONLY, service-role key).
// Never import into client code. Tables are deny-all RLS (migration 0017); only this module
// (and the cron/screener server paths that call it) read or write them.
//
// readCurrent/writeScan delegate to lib/signal-log-store.mjs (the same writer logs calibration signals).

import { createClient } from '@supabase/supabase-js';
import { decodeUniverse, decodeCal } from './universe-codec.mjs';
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

// ── universe: chunked + versioned (migration 0018), calibration split out (migration 0030) ──────────
// One 39 MB jsonb row made Supabase answer 520, so the universe is stored as gzip+base64 chunks
// (lib/universe-codec.mjs) keyed by content version; scan_universe (id = 1) is just the pointer.
// Split layout (plan 2.3): the chunks hold only {structures, feeSchedules} under a version taken from them, and
// {cal, calSuppressed} sit in scan_universe_cal, one small row per structures version. A refresh whose structures
// are unchanged skips the chunk write and only re-stamps the pointer, so pointer.refreshed_at (the D30 freshness
// clock the scan checks) still moves every run. Missing 0030 table -> combined layout, logged loudly, both sides.
const CHUNK_BATCH = 5; // rows per request (~4.5 MB)
const CAL_TABLE = 'scan_universe_cal';

/** PostgREST / Postgres "relation does not exist" (migration 0030 not applied yet). */
export function isMissingTable(error, table = CAL_TABLE) {
  if (!error) return false;
  if (error.code === 'PGRST205' || error.code === '42P01') return true;
  return new RegExp(`${table}`).test(String(error.message ?? '')) && /schema cache|does not exist/.test(String(error.message ?? ''));
}

async function writeChunks(enc, client) {
  const rows = enc.chunks.map((data, idx) => ({ version: enc.version, idx, data }));
  for (const part of chunks(rows, CHUNK_BATCH)) {
    const { error } = await client.from('scan_universe_chunks').upsert(part, { onConflict: 'version,idx' });
    if (error) fail('writeUniverse chunks', error);
  }
  await confirmChunks(enc, client, true);
}

/** true when every chunk idx of enc.version is stored; with `must` a shortfall throws. */
async function confirmChunks(enc, client, must) {
  const have = await client.from('scan_universe_chunks').select('idx').eq('version', enc.version);
  if (have.error) fail('writeUniverse confirm chunks', have.error);
  const ok = have.data.length === enc.chunks.length;
  if (!ok && must) {
    throw new Error(`edges-store writeUniverse: ${have.data.length}/${enc.chunks.length} chunks present for ${enc.version} after insert`);
  }
  return ok;
}

async function readPointerVersion(client) {
  const prevRead = await client.from('scan_universe').select('version,chunk_count').eq('id', 1).maybeSingle();
  if (prevRead.error) fail('writeUniverse read previous pointer', prevRead.error);
  return prevRead.data ?? null;
}

async function flipPointer(enc, events, client) {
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
}

// keep the live version and the immediately previous one (a scan that read the old pointer may still be fetching it)
async function cleanupOld(table, col, version, prevVersion, client) {
  let del = client.from(table).delete().neq(col, version);
  if (prevVersion && prevVersion !== version) del = del.neq(col, prevVersion);
  del = await del;
  return del.error ? del.error.message : null;
}

/**
 * Combined layout (0018). Write order: (1) insert every chunk of the new version, (2) confirm they are all there,
 * (3) flip the pointer, (4) re-read the pointer, (5) delete chunks of every version except the new and the immediately previous one.
 * Failure before (3) leaves the old universe fully intact (orphan new chunks are removed by the next
 * successful write); failure at (5) leaves harmless orphans and is reported, not thrown (new universe is live).
 * @param {{version:string, sha256:string, chunks:string[], gzBytes:number}} enc
 * @param {{events:number}} meta
 * @returns {Promise<{cleanupError?: string}>}
 */
export async function writeUniverse(enc, { events }, client = db()) {
  await writeChunks(enc, client);
  // previous live version: read before the flip; failure here is pre-flip, safe
  const prevVersion = (await readPointerVersion(client))?.version ?? null;
  await flipPointer(enc, events, client);
  const cleanupError = await cleanupOld('scan_universe_chunks', 'version', enc.version, prevVersion, client);
  return cleanupError ? { cleanupError } : {};
}

/**
 * Split layout (0030). enc = { structures: encodeStructures(..), cal: encodeCal(..), combined: () => encodeUniverse(..) }.
 * Order: (1) probe scan_universe_cal (missing -> combined writeUniverse, loud), (2) read the live pointer, (3) chunks:
 * skipped when the pointer already names this structures version AND every chunk is still stored, else insert +
 * confirm, (4) upsert + confirm the cal row for this structures version, (5) flip / re-stamp the pointer (moves
 * refreshed_at every run), (6) delete chunks and cal rows of every version except the new and the previous one.
 * The cal row lands before the pointer, so a scan that sees the new pointer always finds its cal row.
 * @returns {Promise<{layout:'split'|'combined', chunksWritten:boolean, cleanupError?: string}>}
 */
export async function writeUniverseSplit(enc, { events }, client = db(), log = console.warn) {
  const probe = await client.from(CAL_TABLE).select('structures_version').limit(1);
  if (probe.error) {
    if (!isMissingTable(probe.error)) fail('writeUniverse probe scan_universe_cal', probe.error);
    log('[universe] UNIVERSE SPLIT OFF: scan_universe_cal missing (migration 0030 not applied) — writing the combined layout');
    const r = await writeUniverse(enc.combined(), { events }, client);
    return { layout: 'combined', chunksWritten: true, ...r };
  }
  const s = enc.structures;
  const prev = await readPointerVersion(client);
  const prevVersion = prev?.version ?? null;
  const same = prevVersion === s.version && prev?.chunk_count === s.chunks.length && await confirmChunks(s, client, false);
  if (!same) await writeChunks(s, client);

  const calRow = { structures_version: s.version, version: enc.cal.version, sha256: enc.cal.sha256, data: enc.cal.data, written_at: new Date().toISOString() };
  const up = await client.from(CAL_TABLE).upsert(calRow, { onConflict: 'structures_version' });
  if (up.error) fail('writeUniverse cal row', up.error);
  const calBack = await client.from(CAL_TABLE).select('version').eq('structures_version', s.version).maybeSingle();
  if (calBack.error) fail('writeUniverse confirm cal row', calBack.error);
  if (calBack.data?.version !== enc.cal.version) {
    throw new Error(`edges-store writeUniverse: cal row reads ${calBack.data?.version ?? 'nothing'}, expected ${enc.cal.version}`);
  }

  await flipPointer(s, events, client);
  const errs = [
    await cleanupOld('scan_universe_chunks', 'version', s.version, prevVersion, client),
    await cleanupOld(CAL_TABLE, 'structures_version', s.version, prevVersion, client),
  ].filter(Boolean);
  return { layout: 'split', chunksWritten: !same, ...(errs.length ? { cleanupError: errs.join('; ') } : {}) };
}

// Module-level caches: warm lambdas skip the multi-MB chunk fetch while the structures version is unchanged, and
// the cal payload while its own version is unchanged (the per-minute cal read then returns no row at all).
let _cache = null; // { version, value: { structures, feeSchedules, cal?, calSuppressed? (combined layout only) } }
let _calCache = null; // { structuresVersion, version, value: { cal?, calSuppressed? } }
export function _resetUniverseCache() { _cache = null; _calCache = null; }

/**
 * Per scan: (1) the pointer, (2) the chunks only when the pointer's version differs from the cached one, (3) the cal
 * row for that version, filtered to `version <> cached` so an unchanged cal costs an empty response. No cal row for
 * the version -> the chunks' own cal (combined layout, written by older code); missing table -> same, logged loudly.
 * refreshedAt is always the pointer's (re-stamped by every universe run, skipped chunk write or not).
 * @returns {Promise<{structures, feeSchedules, cal?, calSuppressed?, refreshedAt, cacheHit, calCacheHit, calSource}|null>} null when no (versioned) universe is stored
 */
export async function readUniverse(client = db(), log = console.warn) {
  const { data: p, error } = await client.from('scan_universe')
    .select('version,sha256,chunk_count,refreshed_at').eq('id', 1).maybeSingle();
  if (error) fail('readUniverse', error);
  if (!p) return null;
  if (!p.version) {
    log('[universe] pointer has no version — no universe written since migration 0018');
    return null;
  }
  let cacheHit = true;
  if (!_cache || _cache.version !== p.version) {
    cacheHit = false;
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
    // cal / calSuppressed only when stored (combined layout)
    _cache = { version: p.version, value: { structures, feeSchedules, ...(cal ? { cal } : {}), ...(calSuppressed ? { calSuppressed } : {}) } };
  }
  const { structures, feeSchedules, cal: chunkCal, calSuppressed: chunkSup } = _cache.value;
  const fromChunks = { ...(chunkCal ? { cal: chunkCal } : {}), ...(chunkSup ? { calSuppressed: chunkSup } : {}) };

  let calPart, calSource, calCacheHit = false;
  const warm = _calCache && _calCache.structuresVersion === p.version ? _calCache : null;
  let q = client.from(CAL_TABLE).select('version,sha256,data').eq('structures_version', p.version);
  if (warm) q = q.neq('version', warm.version);
  const { data: rows, error: ce } = await q;
  if (ce) {
    if (!isMissingTable(ce)) fail('readUniverse cal row', ce);
    log('[universe] UNIVERSE SPLIT OFF: scan_universe_cal missing (migration 0030 not applied) — reading cal from the chunks');
    calPart = fromChunks; calSource = 'chunks_no_table';
  } else if (rows?.length) {
    const row = rows[0];
    calPart = decodeCal({ data: row.data, sha256: row.sha256 });
    _calCache = { structuresVersion: p.version, version: row.version, value: calPart };
    calSource = 'row';
  } else if (warm) {
    calPart = warm.value; calSource = 'row'; calCacheHit = true;
  } else {
    calPart = fromChunks; calSource = 'chunks';
  }
  return { structures, feeSchedules, ...calPart, refreshedAt: p.refreshed_at, cacheHit, calCacheHit, calSource };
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
