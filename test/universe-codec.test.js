// test/universe-codec.test.js — pure codec for the chunked universe payload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encodeUniverse, decodeUniverse, encodeStructures, decodeStructures, encodeCal, decodeCal, CHUNK_CHARS } from '../lib/universe-codec.mjs';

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

// ── split layout (plan 2.3): structures version from {structures, feeSchedules} only; cal in its own payload ──
const cal = (ask) => ({ binsVersion: 'bv', liveBins: { b1: { lo: 0.5, hi: 0.6 } }, candidates: [{ marketId: 'm1', fee: 0, bestAsk: ask }] });

test('encodeStructures/decodeStructures round-trip; the chunks carry no event count and no cal', () => {
  const { structures, feeSchedules } = sample();
  const enc = encodeStructures({ structures, feeSchedules });
  assert.match(enc.version, /^[0-9a-f]{16}$/);
  assert.ok(enc.chunks.every((c) => c.length <= CHUNK_CHARS));
  assert.deepEqual(decodeStructures(enc), { structures, feeSchedules });
  const raw = decodeUniverse(enc); // the reader decodes split chunks with the same function
  assert.equal(raw.events, undefined);
  assert.equal(raw.cal, undefined);
});

test('structures version: cal change, event count and key order keep it; a structure or fee-schedule change bumps it', () => {
  const { structures, feeSchedules } = sample();
  const v = encodeStructures({ structures, feeSchedules }).version;
  assert.equal(encodeStructures({ structures, feeSchedules, events: 99, cal: cal(0.4) }).version, v);
  const reordered = structures.map((s) => Object.fromEntries(Object.entries(s).reverse()));
  assert.equal(encodeStructures({ structures: reordered, feeSchedules }).version, v);
  assert.notEqual(encodeCal({ cal: cal(0.4) }).version, encodeCal({ cal: cal(0.41) }).version, 'cal has its own version');
  const editedLeg = [{ ...structures[0], legs: [{ ...structures[0].legs[0], endDate: '2027-01-31T00:00:00Z' }, structures[0].legs[1]] }];
  assert.notEqual(encodeStructures({ structures: editedLeg, feeSchedules }).version, v);
  assert.notEqual(encodeStructures({ structures: [...structures, { family: 'threshold', eventId: 'e2', legs: [] }], feeSchedules }).version, v);
  assert.notEqual(encodeStructures({ structures, feeSchedules: [{ feesEnabled: false }] }).version, v);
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
