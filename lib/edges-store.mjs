// lib/edges-store.mjs — edge screener storage (SERVER-ONLY, service-role key).
// Never import into client code. Tables are deny-all RLS (migration 0017); only this module
// (and the cron/screener server paths that call it) read or write them.
//
// readCurrent/writeScan delegate to lib/signal-log-store.mjs (the same writer logs calibration signals).

import { createClient } from '@supabase/supabase-js';
import { decodeUniverse, decodeCal, decodePiece, verifyManifest, assembleSharded, isSharded } from './universe-codec.mjs';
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

// ── universe: chunked + versioned (migration 0018), sharded + calibration split out (migration 0030) ─────────
// One 39 MB jsonb row made Supabase answer 520, so the universe is stored as gzip+base64 chunk rows
// (lib/universe-codec.mjs); scan_universe (id = 1) is the pointer.
// Sharded layout (plan 2.3): 64 content-addressed structure shards + one fee piece, each its own chunk row(s) in
// scan_universe_chunks keyed by the piece version; the pointer's `manifest` lists them and its `version` is the
// manifest version. {cal, calSuppressed} sit in scan_universe_cal, one row per manifest version. A universe run
// writes only pieces not already stored and always re-stamps pointer.refreshed_at (the D30 freshness clock the scan
// checks), so an unchanged universe costs no chunk write. Missing 0030 -> combined layout, logged loudly, both sides.
const CHUNK_BATCH = 5; // rows per request when writing (~4.5 MB worst case)
const PIECE_READ_BATCH = 20; // piece rows per read request (~60 KB each)
const DELETE_BATCH = 100;
const CAL_TABLE = 'scan_universe_cal';

/** PostgREST / Postgres "relation does not exist" (migration 0030 not applied yet). */
export function isMissingTable(error, table = CAL_TABLE) {
  if (!error) return false;
  if (error.code === 'PGRST205' || error.code === '42P01') return true;
  const msg = String(error.message ?? '');
  return msg.includes(table) && /schema cache|does not exist/.test(msg);
}
// "column scan_universe.manifest does not exist" (0030 not applied)
const isMissingColumn = (error) => error?.code === '42703' || error?.code === 'PGRST204' || /manifest.*(does not exist|schema cache)/.test(String(error?.message ?? ''));

async function upsertChunkRows(rows, client) {
  for (const part of chunks(rows, CHUNK_BATCH)) {
    const { error } = await client.from('scan_universe_chunks').upsert(part, { onConflict: 'version,idx' });
    if (error) fail('writeUniverse chunks', error);
  }
}

async function writeChunks(enc, client) {
  await upsertChunkRows(enc.chunks.map((data, idx) => ({ version: enc.version, idx, data })), client);
  const have = await client.from('scan_universe_chunks').select('idx').eq('version', enc.version);
  if (have.error) fail('writeUniverse confirm chunks', have.error);
  if (have.data.length !== enc.chunks.length) {
    throw new Error(`edges-store writeUniverse: ${have.data.length}/${enc.chunks.length} chunks present for ${enc.version} after insert`);
  }
}

/** version -> number of stored chunk rows (every version; a few hundred tiny rows at most). */
async function storedChunkCounts(client) {
  const counts = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client.from('scan_universe_chunks').select('version,idx')
      .order('version', { ascending: true }).order('idx', { ascending: true }).range(from, from + 999);
    if (error) fail('writeUniverse list chunks', error);
    for (const r of data) counts.set(r.version, (counts.get(r.version) ?? 0) + 1);
    if (data.length < 1000) return counts;
  }
}

async function readPrevPointer(client, cols = 'version,chunk_count') {
  const prevRead = await client.from('scan_universe').select(cols).eq('id', 1).maybeSingle();
  if (prevRead.error) fail('writeUniverse read previous pointer', prevRead.error);
  return prevRead.data ?? null;
}

async function upsertPointer(row, client) {
  const ptr = await client.from('scan_universe').upsert({ id: 1, structures: null, fees: null, refreshed_at: new Date().toISOString(), ...row }, { onConflict: 'id' });
  if (ptr.error) fail('writeUniverse pointer', ptr.error);
  const back = await client.from('scan_universe').select('version,chunk_count').eq('id', 1).maybeSingle();
  if (back.error) fail('writeUniverse confirm pointer', back.error);
  if (back.data?.version !== row.version || back.data?.chunk_count !== row.chunk_count) {
    throw new Error(`edges-store writeUniverse: pointer reads ${back.data?.version ?? 'nothing'}, expected ${row.version}`);
  }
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
  // previous live version: its chunks are KEPT after the flip (a scan that read the old pointer may still be fetching them)
  const prevVersion = (await readPrevPointer(client))?.version ?? null;
  await upsertPointer({ version: enc.version, sha256: enc.sha256, chunk_count: enc.chunks.length, gz_bytes: enc.gzBytes, events }, client);
  let del = client.from('scan_universe_chunks').delete().neq('version', enc.version);
  if (prevVersion && prevVersion !== enc.version) del = del.neq('version', prevVersion);
  del = await del;
  return del.error ? { cleanupError: del.error.message } : {};
}

/**
 * Sharded layout (0030). enc = { sharded: encodeShardedUniverse(..), cal: encodeCal(..), combined: () => encodeUniverse(..) }.
 * Order: (1) probe scan_universe_cal (missing -> combined writeUniverse, loud), (2) read the live pointer and list the
 * stored chunk versions, (3) insert + confirm only the pieces not fully stored, (4) upsert + confirm the cal row for
 * the manifest version, (5) flip / re-stamp the pointer (moves refreshed_at every run, changed or not), (6) delete
 * chunk rows of pieces in neither the new nor the previous manifest, and cal rows of other versions.
 * The pieces and the cal row land before the pointer, so a scan that sees the new pointer finds everything it names.
 * @returns {Promise<{layout:'sharded'|'combined', piecesWritten:number, chunksWritten:boolean, cleanupError?: string}>}
 */
export async function writeUniverseSplit(enc, { events }, client = db(), log = console.warn) {
  const probe = await client.from(CAL_TABLE).select('universe_version').limit(1);
  if (probe.error) {
    if (!isMissingTable(probe.error)) fail('writeUniverse probe scan_universe_cal', probe.error);
    log('[universe] UNIVERSE SPLIT OFF: scan_universe_cal missing (migration 0030 not applied) — writing the combined layout');
    const r = await writeUniverse(enc.combined(), { events }, client);
    return { layout: 'combined', piecesWritten: 1, chunksWritten: true, ...r };
  }
  const s = enc.sharded;
  const prev = await readPrevPointer(client, 'version,chunk_count,manifest');
  const stored = await storedChunkCounts(client);
  const missing = s.pieces.filter((p) => stored.get(p.version) !== p.chunks.length);
  if (missing.length) {
    await upsertChunkRows(missing.flatMap((p) => p.chunks.map((data, idx) => ({ version: p.version, idx, data }))), client);
    const back = await client.from('scan_universe_chunks').select('version,idx').in('version', missing.map((p) => p.version));
    if (back.error) fail('writeUniverse confirm chunks', back.error);
    const n = new Map();
    for (const r of back.data) n.set(r.version, (n.get(r.version) ?? 0) + 1);
    const short = missing.filter((p) => n.get(p.version) !== p.chunks.length);
    if (short.length) throw new Error(`edges-store writeUniverse: ${short.length} piece(s) incomplete after insert (${short[0].version})`);
  }

  const calRow = { universe_version: s.version, version: enc.cal.version, sha256: enc.cal.sha256, data: enc.cal.data, written_at: new Date().toISOString() };
  const up = await client.from(CAL_TABLE).upsert(calRow, { onConflict: 'universe_version' });
  if (up.error) fail('writeUniverse cal row', up.error);
  const calBack = await client.from(CAL_TABLE).select('version').eq('universe_version', s.version).maybeSingle();
  if (calBack.error) fail('writeUniverse confirm cal row', calBack.error);
  if (calBack.data?.version !== enc.cal.version) {
    throw new Error(`edges-store writeUniverse: cal row reads ${calBack.data?.version ?? 'nothing'}, expected ${enc.cal.version}`);
  }

  const chunkCount = s.pieces.reduce((a, p) => a + p.chunks.length, 0);
  await upsertPointer({ version: s.version, sha256: s.sha256, chunk_count: chunkCount, gz_bytes: s.gzBytes, events, manifest: s.manifest }, client);

  // keep the live pieces and the previous universe's (a scan that read the old pointer may still be fetching them)
  const keep = new Set(s.pieces.map((p) => p.version));
  if (isSharded(prev)) for (const e of [...prev.manifest.shards, prev.manifest.fee]) keep.add(e.version);
  else if (prev?.version) keep.add(prev.version);
  const errs = [];
  const garbage = [...stored.keys()].filter((v) => !keep.has(v));
  for (const part of chunks(garbage, DELETE_BATCH)) {
    const del = await client.from('scan_universe_chunks').delete().in('version', part);
    if (del.error) { errs.push(del.error.message); break; }
  }
  let delCal = client.from(CAL_TABLE).delete().neq('universe_version', s.version);
  if (prev?.version && prev.version !== s.version) delCal = delCal.neq('universe_version', prev.version);
  delCal = await delCal;
  if (delCal.error) errs.push(delCal.error.message);
  return { layout: 'sharded', piecesWritten: missing.length, chunksWritten: missing.length > 0, ...(errs.length ? { cleanupError: errs.join('; ') } : {}) };
}

// Module-level caches (warm lambdas): the assembled universe by its version, every decoded piece by ITS version (so a
// new manifest costs only its changed pieces), and the cal payload by its own version (an unchanged cal returns no row).
let _cache = null; // { version, value: { structures, feeSchedules, cal?, calSuppressed? (combined layout only) } }
let _pieces = new Map(); // piece version -> decoded payload
let _calCache = null; // { universeVersion, version, value: { cal?, calSuppressed? } }
export function _resetUniverseCache() { _cache = null; _pieces = new Map(); _calCache = null; }

async function readCombined(p, client) {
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
  return { structures, feeSchedules, ...(cal ? { cal } : {}), ...(calSuppressed ? { calSuppressed } : {}) };
}

async function readSharded(p, client) {
  verifyManifest(p);
  const entries = [...p.manifest.shards, p.manifest.fee];
  const need = [...new Map(entries.filter((e) => !_pieces.has(e.version)).map((e) => [e.version, e])).values()];
  const fresh = new Map();
  for (const part of chunks(need, PIECE_READ_BATCH)) {
    const rows = [];
    const want = part.reduce((a, e) => a + e.chunks, 0);
    for (let from = 0; from < want; from += PIECE_READ_BATCH) {
      const { data, error } = await client.from('scan_universe_chunks').select('version,idx,data').in('version', part.map((e) => e.version))
        .order('version', { ascending: true }).order('idx', { ascending: true }).range(from, from + PIECE_READ_BATCH - 1);
      if (error) fail('readUniverse pieces', error);
      rows.push(...data);
      if (data.length < PIECE_READ_BATCH) break;
    }
    for (const e of part) {
      const mine = rows.filter((r) => r.version === e.version);
      if (mine.length !== e.chunks || mine.some((r, i) => r.idx !== i)) {
        throw new Error(`edges-store readUniverse: piece ${e.version} has ${mine.length} chunk rows, manifest says ${e.chunks}`);
      }
      fresh.set(e.version, decodePiece(e, mine.map((r) => r.data)));
    }
  }
  const pieceOf = (e) => fresh.get(e.version) ?? _pieces.get(e.version);
  const value = assembleSharded(p, pieceOf);
  // commit only after the whole universe verified; keep exactly this manifest's pieces
  const live = new Set(entries.map((e) => e.version));
  const next = new Map();
  for (const v of live) next.set(v, pieceOf({ version: v }));
  _pieces = next;
  return { value, piecesFetched: need.length };
}

/**
 * Per scan: (1) the pointer (version + clock), (2) only when its version differs from the cached one: the pointer's
 * manifest and the pieces this lambda has not decoded yet (sharded), or every chunk (combined), (3) the cal row for
 * that version filtered to `version <> cached`, so an unchanged cal costs an empty response. No cal row for the
 * version -> the chunks' own cal (combined layout, written by older code); missing table -> same, logged loudly.
 * refreshedAt is always the pointer's (re-stamped by every universe run, pieces written or not).
 * @returns {Promise<{structures, feeSchedules, cal?, calSuppressed?, refreshedAt, cacheHit, piecesFetched, layout, calCacheHit, calSource}|null>} null when no (versioned) universe is stored
 */
export async function readUniverse(client = db(), log = console.warn) {
  let { data: p, error } = await client.from('scan_universe')
    .select('version,sha256,chunk_count,refreshed_at').eq('id', 1).maybeSingle();
  if (error) fail('readUniverse', error);
  if (!p) return null;
  if (!p.version) {
    log('[universe] pointer has no version — no universe written since migration 0018');
    return null;
  }
  let cacheHit = true, piecesFetched = 0;
  if (!_cache || _cache.version !== p.version) {
    cacheHit = false;
    const full = await client.from('scan_universe').select('version,sha256,chunk_count,refreshed_at,manifest').eq('id', 1).maybeSingle();
    if (full.error && !isMissingColumn(full.error)) fail('readUniverse manifest', full.error);
    if (!full.error && full.data?.version) p = full.data; // the row as of this read (version may have moved on)
    if (isSharded(p)) {
      const r = await readSharded(p, client);
      _cache = { version: p.version, layout: 'sharded', value: r.value };
      piecesFetched = r.piecesFetched;
    } else {
      _cache = { version: p.version, layout: 'combined', value: await readCombined(p, client) };
    }
  }
  const { structures, feeSchedules, cal: chunkCal, calSuppressed: chunkSup } = _cache.value;
  const fromChunks = { ...(chunkCal ? { cal: chunkCal } : {}), ...(chunkSup ? { calSuppressed: chunkSup } : {}) };

  let calPart, calSource, calCacheHit = false;
  const warm = _calCache && _calCache.universeVersion === p.version ? _calCache : null;
  let q = client.from(CAL_TABLE).select('version,sha256,data').eq('universe_version', p.version);
  if (warm) q = q.neq('version', warm.version);
  const { data: rows, error: ce } = await q;
  if (ce) {
    if (!isMissingTable(ce)) fail('readUniverse cal row', ce);
    log('[universe] UNIVERSE SPLIT OFF: scan_universe_cal missing (migration 0030 not applied) — reading cal from the chunks');
    calPart = fromChunks; calSource = 'chunks_no_table';
  } else if (rows?.length) {
    const row = rows[0];
    calPart = decodeCal({ data: row.data, sha256: row.sha256 });
    _calCache = { universeVersion: p.version, version: row.version, value: calPart };
    calSource = 'row';
  } else if (warm) {
    calPart = warm.value; calSource = 'row'; calCacheHit = true;
  } else {
    calPart = fromChunks; calSource = 'chunks';
  }
  return {
    structures, feeSchedules, ...calPart, refreshedAt: p.refreshed_at, cacheHit, piecesFetched,
    layout: _cache.layout, calCacheHit, calSource,
  };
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
