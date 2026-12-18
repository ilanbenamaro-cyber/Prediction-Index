// lib/universe-codec.mjs — pure codec for the stored universe: canonical JSON -> gzip -> base64 ->
// chunks small enough for one PostgREST row each (the single 39 MB jsonb row got a Cloudflare 520).
//
// Two layouts (plan 2.3, migration 0030):
// - split (current): encodeStructures = {structures, feeSchedules} in chunks, version = sha256 of the canonical JSON
//   of exactly those two fields (no event count, no calibration), so a refresh that only moves quotes keeps the
//   version and the chunk write is skipped. encodeCal = {cal?, calSuppressed?} as ONE gzip+base64 text in its own
//   small row (scan_universe_cal), keyed by the structures version it belongs to (cal.candidates index feeSchedules).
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

/**
 * Structures-only payload. version = first 16 hex of sha256(canonical JSON of {structures, feeSchedules}): it moves
 * only when a structure or a fee schedule changes. sha256 = sha of the gzip bytes (integrity check on read).
 * @returns {{version:string, sha256:string, chunks:string[], bytes:number, gzBytes:number}}
 */
export function encodeStructures({ structures, feeSchedules }) {
  const { json, gz, sha256 } = gzJson({ structures, feeSchedules });
  return { version: sha256Hex(json).slice(0, 16), sha256, chunks: toChunks(gz.toString('base64')), bytes: json.length, gzBytes: gz.length };
}

/** @returns {{structures:any[], feeSchedules:any[]}} throws on sha mismatch / bad data */
export function decodeStructures({ chunks, sha256 }) {
  const { structures, feeSchedules } = unGzJson(chunks.join(''), sha256, 'structures');
  return { structures, feeSchedules };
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
