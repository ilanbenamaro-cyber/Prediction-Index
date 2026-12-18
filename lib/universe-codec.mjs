// lib/universe-codec.mjs — pure codec for the stored universe: canonical JSON -> gzip -> base64 ->
// chunks small enough for one PostgREST row each (the single 39 MB jsonb row got a Cloudflare 520).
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

/** @returns {{version:string, sha256:string, chunks:string[], bytes:number, gzBytes:number}} */
export function encodeUniverse({ structures, feeSchedules, events, cal, calSuppressed }) {
  // `cal` (calibration candidates + the live bins they were chosen with) is optional: without it the payload,
  // and so the version, are byte-identical to phase 1. `calSuppressed` ({reason, binsVersion, binsBuiltAt?}) is
  // stored only when bins exist but are too old to rate on; it never rides along with a `cal`.
  if (cal && calSuppressed) throw new Error('universe-codec: cal and calSuppressed are exclusive');
  const payload = { structures, feeSchedules, events, ...(cal ? { cal } : {}), ...(calSuppressed ? { calSuppressed } : {}) };
  const json = Buffer.from(JSON.stringify(canon(payload)), 'utf8');
  const gz = gzipSync(json, { level: 6 });
  const sha256 = sha256Hex(gz);
  const b64 = gz.toString('base64');
  const chunks = [];
  for (let i = 0; i < b64.length; i += CHUNK_CHARS) chunks.push(b64.slice(i, i + CHUNK_CHARS));
  if (chunks.length === 0) chunks.push('');
  return { version: sha256.slice(0, 16), sha256, chunks, bytes: json.length, gzBytes: gz.length };
}

/** @returns {{structures:any[], feeSchedules:any[], events:number, cal?:any, calSuppressed?:any}} throws on sha mismatch / bad data */
export function decodeUniverse({ chunks, sha256 }) {
  const gz = Buffer.from(chunks.join(''), 'base64');
  const got = sha256Hex(gz);
  if (got !== sha256) throw new Error(`universe-codec: sha256 mismatch (expected ${sha256}, got ${got})`);
  const { structures, feeSchedules, events, cal, calSuppressed } = JSON.parse(gunzipSync(gz).toString('utf8'));
  // no cal key = phase-1 payload (or calibration off / suppressed)
  return { structures, feeSchedules, events, ...(cal ? { cal } : {}), ...(calSuppressed ? { calSuppressed } : {}) };
}
