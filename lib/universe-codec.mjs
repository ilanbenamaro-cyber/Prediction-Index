// lib/universe-codec.mjs — pure codec for the stored universe: canonical JSON -> gzip -> base64 ->
// chunks small enough for one PostgREST row each (the single 39 MB jsonb row got a Cloudflare 520).
//
// Two layouts (plan 2.3, migration 0030):
// - sharded (current): the structures are split into SHARD_COUNT shards by a stable hash of the event id, plus one
//   small fee-schedules piece. Every piece is content-addressed (version = 's-'/'f-' + 16 hex of the sha256 of its
//   canonical JSON) and stored as its own gzip+base64 chunk row(s), so a universe run rewrites, and a scan downloads,
//   only the pieces that changed. The MANIFEST (pointer row) lists the ordered piece versions; its version (16 hex of
//   the sha256 over shardCount + the ordered shard versions + the fee version) is "the universe version" everywhere.
//   Calibration ({cal?, calSuppressed?}, encodeCal) is ONE gzip+base64 text in scan_universe_cal, keyed by that
//   manifest version (cal.candidates[].fee index the fee piece of the same manifest).
// - combined (legacy, and the fallback while 0030 is not applied): encodeUniverse = everything in the chunks.
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

export const CHUNK_CHARS = 900_000;

const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex');

// stable key order so identical universes hash to the same version
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = canon(v[k]);
    return o;
  }
  return v;
}

const toChunks = (b64) => {
  const chunks = [];
  for (let i = 0; i < b64.length; i += CHUNK_CHARS) chunks.push(b64.slice(i, i + CHUNK_CHARS));
  if (chunks.length === 0) chunks.push('');
  return chunks;
};
const gzJson = (payload) => {
  const json = Buffer.from(JSON.stringify(canon(payload)), 'utf8');
  const gz = gzipSync(json, { level: 6 });
  return { json, gz, sha256: sha256Hex(gz) };
};
const unGzJson = (b64, sha256, what) => {
  const gz = Buffer.from(b64, 'base64');
  const got = sha256Hex(gz);
  if (got !== sha256) throw new Error(`universe-codec: ${what} sha256 mismatch (expected ${sha256}, got ${got})`);
  return JSON.parse(gunzipSync(gz).toString('utf8'));
};

export const SHARD_COUNT = 64;
export const MANIFEST_FORMAT = 1;

/** Stable shard of an event: first 4 bytes of sha256(String(eventId)) mod n. Independent of gamma order. */
export function shardOf(eventId, n = SHARD_COUNT) {
  return createHash('sha256').update(String(eventId)).digest().readUInt32BE(0) % n;
}

// one content-addressed piece: version from the canonical JSON, sha256 of the gzip bytes for the read-side check
function encodePiece(prefix, payload) {
  const { json, gz, sha256 } = gzJson(payload);
  return { version: `${prefix}-${sha256Hex(json).slice(0, 16)}`, sha256, chunks: toChunks(gz.toString('base64')), bytes: json.length, gzBytes: gz.length };
}

/** sha256 over what the manifest promises: shard count + ordered shard versions + fee version (hex). */
export function manifestSha(manifest) {
  return sha256Hex(Buffer.from(JSON.stringify(canon({
    format: manifest.format, shardCount: manifest.shardCount,
    shards: manifest.shards.map((x) => x.version), fee: manifest.fee.version,
  })), 'utf8'));
}

/**
 * Sharded layout. Structures keep gamma order inside a shard (event ids are unique; the order is stable run to run).
 * @returns {{version:string, sha256:string, manifest:object, pieces:{version:string,sha256:string,chunks:string[]}[], bytes:number, gzBytes:number}}
 *   pieces = the distinct pieces (two identical shards share one), manifest = what the pointer row stores
 */
export function encodeShardedUniverse({ structures, feeSchedules }, shardCount = SHARD_COUNT) {
  const buckets = Array.from({ length: shardCount }, () => []);
  for (const st of structures) buckets[shardOf(st.eventId, shardCount)].push(st);
  const shards = buckets.map((b) => encodePiece('s', { structures: b }));
  const fee = encodePiece('f', { feeSchedules });
  const entry = (x) => ({ version: x.version, sha256: x.sha256, chunks: x.chunks.length, gzBytes: x.gzBytes });
  const manifest = { format: MANIFEST_FORMAT, shardCount, shards: shards.map(entry), fee: entry(fee) };
  const sha256 = manifestSha(manifest);
  const pieces = [...new Map([...shards, fee].map((x) => [x.version, x])).values()];
  return {
    version: sha256.slice(0, 16), sha256, manifest: { ...manifest, version: sha256.slice(0, 16) }, pieces,
    bytes: [...shards, fee].reduce((a, x) => a + x.bytes, 0), gzBytes: [...shards, fee].reduce((a, x) => a + x.gzBytes, 0),
  };
}

/** true when a pointer row carries a manifest for its own version (sharded layout). */
export const isSharded = (pointer) => !!pointer?.manifest && pointer.manifest.version === pointer.version;

/** Decode + verify one piece: gzip sha from the manifest AND the content sha behind its version. */
export function decodePiece(entry, chunks) {
  const payload = unGzJson(chunks.join(''), entry.sha256, `piece ${entry.version}`);
  const got = sha256Hex(Buffer.from(JSON.stringify(canon(payload)), 'utf8')).slice(0, 16);
  if (!entry.version.endsWith(`-${got}`)) throw new Error(`universe-codec: piece ${entry.version} content sha256 mismatch (got ${got})`);
  return payload;
}

/** Verify a pointer's manifest (sha256 + version) without touching the pieces. Throws on mismatch. */
export function verifyManifest({ version, sha256, manifest }) {
  if (!manifest || manifest.format !== MANIFEST_FORMAT || !Array.isArray(manifest.shards) || manifest.shards.length !== manifest.shardCount || !manifest.fee) {
    throw new Error('universe-codec: malformed manifest');
  }
  const got = manifestSha(manifest);
  if (got !== sha256 || got.slice(0, 16) !== version || manifest.version !== version) {
    throw new Error(`universe-codec: manifest sha256 mismatch (pointer ${version}/${sha256}, manifest hashes to ${got})`);
  }
}

/**
 * Assemble a sharded universe. pieceOf(entry) -> decoded payload (a cache, or decodePiece over fetched rows).
 * @returns {{structures:any[], feeSchedules:any[]}}
 */
export function assembleSharded(pointer, pieceOf) {
  verifyManifest(pointer);
  const structures = [];
  for (const e of pointer.manifest.shards) structures.push(...pieceOf(e).structures);
  return { structures, feeSchedules: pieceOf(pointer.manifest.fee).feeSchedules };
}

/** Pure full decode (verify-edges): rowsByVersion = Map(version -> [{idx,data}]). Verifies manifest + every piece. */
export function decodeShardedUniverse(pointer, rowsByVersion) {
  return assembleSharded(pointer, (e) => {
    const rows = [...(rowsByVersion.get(e.version) ?? [])].sort((a, b) => a.idx - b.idx);
    if (rows.length !== e.chunks || rows.some((r, i) => r.idx !== i)) {
      throw new Error(`universe-codec: piece ${e.version} has ${rows.length} chunk rows, manifest says ${e.chunks}`);
    }
    return decodePiece(e, rows.map((r) => r.data));
  });
}

/**
 * Calibration payload for scan_universe_cal: {cal} or {calSuppressed} or {} (calibration off / no bins / aborted).
 * version = first 16 hex of sha256(canonical JSON); data = gzip+base64 (≈ 4x smaller than jsonb: 235 KB -> 75 KB).
 * @returns {{version:string, sha256:string, data:string, bytes:number, gzBytes:number}}
 */
export function encodeCal({ cal, calSuppressed }) {
  if (cal && calSuppressed) throw new Error('universe-codec: cal and calSuppressed are exclusive');
  const { json, gz, sha256 } = gzJson({ ...(cal ? { cal } : {}), ...(calSuppressed ? { calSuppressed } : {}) });
  return { version: sha256Hex(json).slice(0, 16), sha256, data: gz.toString('base64'), bytes: json.length, gzBytes: gz.length };
}

/** @returns {{cal?:any, calSuppressed?:any}} throws on sha mismatch / bad data */
export function decodeCal({ data, sha256 }) {
  const { cal, calSuppressed } = unGzJson(data, sha256, 'cal');
  return { ...(cal ? { cal } : {}), ...(calSuppressed ? { calSuppressed } : {}) };
}

/** Combined (legacy) layout: everything in the chunks; version = sha of the gzip. Used only as the 0030-missing fallback.
 * @returns {{version:string, sha256:string, chunks:string[], bytes:number, gzBytes:number}} */
export function encodeUniverse({ structures, feeSchedules, events, cal, calSuppressed }) {
  // `cal` (calibration candidates + the live bins they were chosen with) is optional: without it the payload,
  // and so the version, are byte-identical to phase 1. `calSuppressed` ({reason, binsVersion, binsBuiltAt?}) is
  // stored only when bins exist but are too old to rate on; it never rides along with a `cal`.
  if (cal && calSuppressed) throw new Error('universe-codec: cal and calSuppressed are exclusive');
  const payload = { structures, feeSchedules, events, ...(cal ? { cal } : {}), ...(calSuppressed ? { calSuppressed } : {}) };
  const { json, gz, sha256 } = gzJson(payload);
  return { version: sha256.slice(0, 16), sha256, chunks: toChunks(gz.toString('base64')), bytes: json.length, gzBytes: gz.length };
}

/** @returns {{structures:any[], feeSchedules:any[], events:number, cal?:any, calSuppressed?:any}} throws on sha mismatch / bad data */
export function decodeUniverse({ chunks, sha256 }) {
  const { structures, feeSchedules, events, cal, calSuppressed } = unGzJson(chunks.join(''), sha256, 'universe');
  // no cal key = phase-1 payload (or calibration off / suppressed), or a split-layout structures payload
  return { structures, feeSchedules, events, ...(cal ? { cal } : {}), ...(calSuppressed ? { calSuppressed } : {}) };
}
