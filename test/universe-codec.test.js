// test/universe-codec.test.js — pure codec for the chunked universe payload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encodeUniverse, decodeUniverse, CHUNK_CHARS } from '../lib/universe-codec.mjs';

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
