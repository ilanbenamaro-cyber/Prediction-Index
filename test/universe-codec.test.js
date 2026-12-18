// test/universe-codec.test.js — pure codec for the chunked universe payload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createHash } from 'node:crypto';
import {
  encodeUniverse, decodeUniverse, encodeCal, decodeCal, CHUNK_CHARS,
  encodeShardedUniverse, decodeShardedUniverse, shardOf, isSharded, SHARD_COUNT,
} from '../lib/universe-codec.mjs';

const sample = () => ({
  structures: [{ family: 'deadline', eventId: 'e1', legs: [{ marketId: 'm1', yesToken: 'y1', noToken: 'n1', fee: 0 }, { marketId: 'm2', yesToken: 'y2', noToken: 'n2', fee: null }] }],
  feeSchedules: [{ feesEnabled: true, feeSchedule: { rate: 0.04, exponent: 1, takerOnly: true } }],
  events: 7,
});

test('round-trips structures, feeSchedules, events', () => {
  const enc = encodeUniverse(sample());
  assert.equal(enc.version, enc.sha256.slice(0, 16));
  assert.match(enc.sha256, /^[0-9a-f]{64}$/);
  assert.ok(enc.chunks.length >= 1 && enc.chunks.every((c) => c.length <= CHUNK_CHARS));
  assert.ok(enc.bytes > 0 && enc.gzBytes > 0);
  assert.deepEqual(decodeUniverse({ chunks: enc.chunks, sha256: enc.sha256 }), sample());
});

test('empty structures round-trip', () => {
  const u = { structures: [], feeSchedules: [], events: 0 };
  const enc = encodeUniverse(u);
  assert.deepEqual(decodeUniverse({ chunks: enc.chunks, sha256: enc.sha256 }), u);
});

test('same input -> same version (deterministic)', () => {
  assert.equal(encodeUniverse(sample()).version, encodeUniverse(sample()).version);
});

test('corrupted chunk throws (sha mismatch)', () => {
  const enc = encodeUniverse(sample());
  const c = enc.chunks[0];
  const bad = [c.slice(0, 10) + (c[10] === 'A' ? 'B' : 'A') + c.slice(11), ...enc.chunks.slice(1)];
  assert.throws(() => decodeUniverse({ chunks: bad, sha256: enc.sha256 }), /sha256/);
});

test('payload just over one chunk -> 2 chunks, still round-trips', () => {
  // base64 of random bytes gzips to ~75% of its length; 1.02 * CHUNK_CHARS chars lands gz-base64 just past 1 chunk
  const blob = randomBytes(Math.ceil(CHUNK_CHARS * 1.02 * 0.75)).toString('base64');
  const u = { structures: [{ blob }], feeSchedules: [], events: 1 };
  const enc = encodeUniverse(u);
  assert.equal(enc.chunks.length, 2);
  assert.equal(enc.chunks[0].length, CHUNK_CHARS);
  assert.deepEqual(decodeUniverse({ chunks: enc.chunks, sha256: enc.sha256 }), u);
});

// ── sharded layout (plan 2.3): content-addressed shards + fee piece under a manifest; cal in its own payload ──
const cal = (ask) => ({ binsVersion: 'bv', liveBins: { b1: { lo: 0.5, hi: 0.6 } }, candidates: [{ marketId: 'm1', fee: 0, bestAsk: ask }] });
const st = (id, q = `Q${id}`) => ({ family: 'exclusive', eventId: String(id), legs: [{ marketId: `m${id}`, question: q, yesToken: `y${id}`, noToken: `n${id}`, fee: 0 }] });
const many = (n) => Array.from({ length: n }, (_, i) => st(1_000_000 + i));
const FEES = [{ feesEnabled: true, feeSchedule: { rate: 0.04, exponent: 1, takerOnly: true } }];
const rowsOf = (enc) => new Map(enc.pieces.map((p) => [p.version, p.chunks.map((data, idx) => ({ idx, data }))]));
const pointerOf = (enc) => ({ version: enc.version, sha256: enc.sha256, manifest: enc.manifest });
const changedPieces = (a, b) => { const s = new Set(a.pieces.map((p) => p.version)); return b.pieces.filter((p) => !s.has(p.version)); };

test('shardOf: stable, in range, independent of order and of other events; spreads ids over the shards', () => {
  assert.equal(shardOf('1583073'), shardOf(1583073));
  assert.equal(shardOf('1583073'), shardOf('1583073'));
  const seen = new Set(many(2000).map((x) => shardOf(x.eventId)));
  assert.ok([...seen].every((k) => k >= 0 && k < SHARD_COUNT));
  assert.equal(seen.size, SHARD_COUNT, '2000 ids reach every shard');
  // pinned values: a change here re-shards every stored universe (a one-off full rewrite), so make it deliberate
  assert.deepEqual(['1583073', '1502449', 'e1'].map((id) => shardOf(id)), ['1583073', '1502449', 'e1'].map((id) => createHash('sha256').update(id).digest().readUInt32BE(0) % 64));
});

test('sharded round-trip: every structure comes back once, fee schedules intact; manifest verified', () => {
  const structures = many(300);
  const enc = encodeShardedUniverse({ structures, feeSchedules: FEES });
  assert.equal(enc.manifest.shards.length, SHARD_COUNT);
  assert.match(enc.version, /^[0-9a-f]{16}$/);
  assert.equal(enc.version, enc.sha256.slice(0, 16));
  assert.ok(enc.manifest.shards.every((e) => /^s-[0-9a-f]{16}$/.test(e.version)) && /^f-[0-9a-f]{16}$/.test(enc.manifest.fee.version));
  const dec = decodeShardedUniverse(pointerOf(enc), rowsOf(enc));
  assert.deepEqual(dec.feeSchedules, FEES);
  assert.deepEqual(dec.structures.map((x) => x.eventId).sort(), structures.map((x) => x.eventId).sort());
  assert.equal(isSharded(pointerOf(enc)), true);
  assert.equal(isSharded({ version: 'x', manifest: enc.manifest }), false, 'a stale manifest (older code flipped the pointer) is not sharded');
});

test('manifest version: cal, event count and gamma order across shards keep it; one edited/added event moves exactly one shard', () => {
  const structures = many(300);
  const a = encodeShardedUniverse({ structures, feeSchedules: FEES });
  assert.equal(encodeShardedUniverse({ structures, feeSchedules: FEES, events: 99, cal: cal(0.4) }).version, a.version);
  // moving an event to the end of the list changes nothing unless another event of its shard sat after it
  const sh = shardOf(structures[0].eventId);
  const others = structures.filter((x, i) => i > 0 && shardOf(x.eventId) !== sh);
  const sameShard = structures.filter((x) => shardOf(x.eventId) === sh);
  assert.equal(encodeShardedUniverse({ structures: [...others, ...sameShard], feeSchedules: FEES }).version, a.version);
  const edited = structures.map((x, i) => (i === 7 ? st(x.eventId, 'edited question') : x));
  const b = encodeShardedUniverse({ structures: edited, feeSchedules: FEES });
  assert.notEqual(b.version, a.version);
  assert.deepEqual(changedPieces(a, b).map((p) => p.version), [b.manifest.shards[shardOf(structures[7].eventId)].version]);
  const c = encodeShardedUniverse({ structures: [...structures, st(42)], feeSchedules: FEES });
  assert.equal(changedPieces(a, c).length, 1);
  assert.equal(c.manifest.shards[shardOf('42')].version, changedPieces(a, c)[0].version);
  // a fee change moves only the fee piece (and the manifest)
  const d = encodeShardedUniverse({ structures, feeSchedules: [{ feesEnabled: false }] });
  assert.notEqual(d.version, a.version);
  assert.deepEqual(changedPieces(a, d).map((p) => p.version), [d.manifest.fee.version]);
});

test('sharded decode fails loudly: corrupted piece, tampered manifest, missing chunk row', () => {
  const enc = encodeShardedUniverse({ structures: many(50), feeSchedules: FEES });
  const rows = rowsOf(enc);
  const v = enc.manifest.shards.find((e) => e.chunks === 1).version;
  const r0 = rows.get(v)[0];
  const bad = new Map(rows); bad.set(v, [{ idx: 0, data: r0.data.slice(0, 10) + (r0.data[10] === 'A' ? 'B' : 'A') + r0.data.slice(11) }]);
  assert.throws(() => decodeShardedUniverse(pointerOf(enc), bad), /sha256|incorrect header|invalid/);
  const forged = structuredClone(enc.manifest);
  const j = forged.shards.findIndex((e) => e.version !== forged.shards[0].version);
  forged.shards[0] = { ...forged.shards[j] };
  assert.throws(() => decodeShardedUniverse({ ...pointerOf(enc), manifest: forged }, rows), /manifest sha256 mismatch/);
  const gone = new Map(rows); gone.delete(enc.manifest.fee.version);
  assert.throws(() => decodeShardedUniverse(pointerOf(enc), gone), /chunk rows/);
  // a piece whose gzip sha matches but whose content does not hash to its version (forged entry) is rejected
  const other = enc.manifest.shards.find((e) => e.version !== v);
  const swapped = structuredClone(enc.manifest);
  swapped.shards = swapped.shards.map((e) => (e.version === v ? { ...e, sha256: other.sha256 } : e));
  const swappedRows = new Map(rows); swappedRows.set(v, rows.get(other.version));
  assert.throws(() => decodeShardedUniverse({ ...pointerOf(enc), manifest: swapped }, swappedRows), /content sha256 mismatch|manifest sha256 mismatch/);
});

test('encodeCal/decodeCal round-trip: cal, calSuppressed, neither; exclusive; corrupt data throws', () => {
  const c = cal(0.4);
  assert.deepEqual(decodeCal(encodeCal({ cal: c })), { cal: c });
  const sup = { reason: 'bins_stale', binsVersion: 'bv', binsBuiltAt: '2026-12-01T00:00:00Z' };
  assert.deepEqual(decodeCal(encodeCal({ cal: null, calSuppressed: sup })), { calSuppressed: sup });
  assert.deepEqual(decodeCal(encodeCal({})), {});
  assert.equal(encodeCal({ cal: c }).version, encodeCal({ cal: c, calSuppressed: null }).version);
  assert.throws(() => encodeCal({ cal: c, calSuppressed: sup }), /exclusive/);
  const enc = encodeCal({ cal: c });
  const bad = enc.data.slice(0, 10) + (enc.data[10] === 'A' ? 'B' : 'A') + enc.data.slice(11);
  assert.throws(() => decodeCal({ data: bad, sha256: enc.sha256 }), /sha256/);
});
