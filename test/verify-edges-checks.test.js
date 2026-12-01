import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/edges/detect.js';
import { walkBasket } from '../core/edges/book.js';
import {
  checkUniverse, checkEdgesFresh, checkEdge, checkAnchors, buildTokenFeeFn,
} from '../lib/verify-edges-checks.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const min = (m) => new Date(NOW - m * 60_000).toISOString();
const sha = (s) => createHash('sha256').update(s).digest('hex');

// a real, schema-valid edge built through walkBasket
function mkEdge(over = {}) {
  const books = [[{ price: 0.4, size: 100 }], [{ price: 0.5, size: 80 }]];
  const w = walkBasket(books, 1, [() => 0, () => 0]);
  return {
    id: 'abcdef0123456789', family: 'threshold', eventId: 'e1',
    legs: [
      { marketId: 'm1', token: 't1', side: 'YES', question: 'q1' },
      { marketId: 'm2', token: 't2', side: 'NO', question: 'q2' },
    ],
    payout: 1, maxLevels: w.maxLevels, shares: w.shares, perShareCost: w.perShareCost,
    gross: w.gross, net: w.net, netPerShare: w.net / w.shares, annualized: 1, daysToResolution: 10, minOrderShares: null,
    tradable: true, reason: null, booksSha256: sha(canonicalJson(w.booksTouched)),
    booksUsed: w.booksTouched, computedAt: min(1), ...over,
  };
}
const feeZero = new Map([['t1', () => 0], ['t2', () => 0]]);
const good = (e = mkEdge()) => checkEdge(e, { tokenFeeFn: feeZero });

test('valid edge passes', () => {
  const r = good();
  assert.deepEqual(r.failures, []);
  assert.equal(r.replaySkipped, false);
});
test('hash mismatch -> fail', () => {
  const r = good(mkEdge({ booksSha256: 'f'.repeat(64) }));
  assert.ok(r.failures.some((f) => /booksSha256/.test(f)));
});
test('replay mismatch -> fail', () => {
  const e = mkEdge();
  const tampered = mkEdge({ shares: e.shares + 5 });
  assert.ok(good(tampered).failures.some((f) => /replay.*shares/.test(f)));
  assert.ok(good(mkEdge({ perShareCost: e.perShareCost + 0.01 })).failures.some((f) => /replay.*perShareCost/.test(f)));
});
test('schema-invalid edge -> fail', () => {
  const r = good(mkEdge({ family: 'nope' }));
  assert.ok(r.failures.some((f) => /schema/.test(f)));
});
test('tradable with net<=0 -> fail', () => {
  const r = good(mkEdge({ net: 0 }));
  assert.ok(r.failures.some((f) => /net/.test(f)));
});
test('tradable with daysToResolution<=0 -> fail', () => {
  const r = good(mkEdge({ daysToResolution: 0 }));
  assert.ok(r.failures.some((f) => /daysToResolution/.test(f)));
});
test('tradable with unknown fee -> fail; non-tradable with unknown fee -> skipped, not failure', () => {
  const unknown = new Map([['t1', null], ['t2', () => 0]]);
  const bad = checkEdge(mkEdge(), { tokenFeeFn: unknown });
  assert.ok(bad.failures.some((f) => /fee/.test(f)));
  const ok = checkEdge(mkEdge({ tradable: false, reason: 'fee_unknown' }), { tokenFeeFn: unknown });
  assert.deepEqual(ok.failures, []);
  assert.equal(ok.replaySkipped, true);
});
test('missing logged_edge handled by checkEdge', () => {
  const r = checkEdge(mkEdge(), { tokenFeeFn: feeZero, logged: null });
  assert.ok(r.failures.some((f) => /logged_edge/.test(f)));
  assert.deepEqual(checkEdge(mkEdge(), { tokenFeeFn: feeZero, logged: {} }).failures, []);
});

test('anchor pointing at a later opened -> fail', () => {
  const events = [{ edge_id: 'a', kind: 'opened', seq: 3 }, { edge_id: 'a', kind: 'closed', seq: 5 }, { edge_id: 'a', kind: 'opened', seq: 9 }];
  assert.ok(checkAnchors(events, [{ edge_id: 'a', opened_seq: 9 }]).failures.length === 1);
  assert.deepEqual(checkAnchors(events, [{ edge_id: 'a', opened_seq: 3 }]).failures, []);
  assert.equal(checkAnchors(events, []).failures.length, 1); // missing anchor
  assert.deepEqual(checkAnchors([{ edge_id: 'b', kind: 'resized', seq: 1 }], []).failures, []);
});

const ptr = (over = {}) => ({ version: 'v1', sha256: 'x', chunk_count: 2, gz_bytes: 10, events: 5, refreshed_at: min(10), ...over });
const chunks = [{ idx: 0, data: 'a' }, { idx: 1, data: 'b' }];
const okDecode = () => ({ structures: [], feeSchedules: [], events: 5 });
test('fresh universe passes', () => {
  const r = checkUniverse({ pointer: ptr(), chunkRows: chunks, nowMs: NOW, decode: okDecode });
  assert.deepEqual(r.failures, []);
  assert.ok(r.decoded);
});
test('stale / future / missing / bad-chunk-count / decode-throw universe -> fail', () => {
  const f = (p, c = chunks, d = okDecode) => checkUniverse({ pointer: p, chunkRows: c, nowMs: NOW, decode: d }).failures.length;
  assert.ok(f(ptr({ refreshed_at: min(46) })) > 0);
  assert.ok(f(ptr({ refreshed_at: min(-5) })) > 0);
  assert.ok(f(null) > 0);
  assert.ok(f(ptr({ version: null })) > 0);
  assert.ok(f(ptr(), [chunks[0]]) > 0);
  assert.ok(f(ptr(), chunks, () => { throw new Error('sha256 mismatch'); }) > 0);
});

test('edges_current: empty + fresh universe -> pass with note; stale -> fail', () => {
  const r = checkEdgesFresh({ rows: [], nowMs: NOW });
  assert.deepEqual(r.failures, []);
  assert.ok(r.notes.some((n) => /no edges right now/.test(n)));
  assert.equal(checkEdgesFresh({ rows: [{ updated_at: min(6) }], nowMs: NOW }).failures.length, 1);
  assert.deepEqual(checkEdgesFresh({ rows: [{ updated_at: min(1) }, { updated_at: min(30) }], nowMs: NOW }).failures, []);
});

test('buildTokenFeeFn resolves via leg.fee index; null/unknown stay null', () => {
  const u = {
    feeSchedules: [{ feesEnabled: false }, { feesEnabled: true, feeSchedule: { takerOnly: true, exponent: 1, rate: 0.1 } }, { feesEnabled: true, feeSchedule: { exponent: 2 } }],
    structures: [{ legs: [
      { yesToken: 'a', noToken: 'b', fee: 1 }, { yesToken: 'c', noToken: 'd', fee: null }, { yesToken: 'e', noToken: 'f', fee: 2 },
    ] }],
  };
  const m = buildTokenFeeFn(u);
  assert.ok(Math.abs(m.get('a')(0.5) - 0.025) < 1e-12);
  assert.equal(m.get('b')(0.5), m.get('a')(0.5));
  assert.equal(m.get('c'), null);
  assert.equal(m.get('e'), null);
  assert.equal(m.get('zzz'), undefined);
});
