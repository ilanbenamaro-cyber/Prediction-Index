import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/edges/detect.js';
import { walkBasket } from '../core/edges/book.js';
import { encodeShardedUniverse } from '../lib/universe-codec.mjs';
import {
  checkUniverse, checkEdgesFresh, checkEdge, checkAnchors, buildTokenFeeFn,
  classifyProbe, classifyDeleteProbe, checkCount, summaryLine, expectedReason, buildStructureIndex,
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

test('sharded universe (0030): real decode verifies the manifest and every piece; a corrupt or missing piece fails', () => {
  const u = {
    structures: Array.from({ length: 120 }, (_, i) => ({ family: 'exclusive', eventId: `e${i}`, legs: [{ yesToken: `y${i}`, noToken: `n${i}`, fee: 0 }] })),
    feeSchedules: [{ feesEnabled: false }],
  };
  const enc = encodeShardedUniverse(u);
  const pointer = { version: enc.version, sha256: enc.sha256, chunk_count: 65, gz_bytes: enc.gzBytes, events: 5, refreshed_at: min(10), manifest: enc.manifest };
  const rows = enc.pieces.flatMap((p) => p.chunks.map((data, idx) => ({ version: p.version, idx, data })));
  const ok = checkUniverse({ pointer, chunkRows: rows, nowMs: NOW, decode: okDecode });
  assert.deepEqual(ok.failures, []);
  assert.equal(ok.decoded.structures.length, 120);
  assert.ok(ok.notes.some((n) => /manifest \+ 64 shards \+ fee piece sha verified/.test(n)));
  const victim = enc.manifest.shards[0].version;
  const corrupt = rows.map((r) => (r.version === victim ? { ...r, data: r.data.slice(0, 12) + (r.data[12] === 'A' ? 'B' : 'A') + r.data.slice(13) } : r));
  assert.equal(checkUniverse({ pointer, chunkRows: corrupt, nowMs: NOW, decode: okDecode }).failures.length, 1);
  assert.equal(checkUniverse({ pointer, chunkRows: rows.filter((r) => r.version !== enc.manifest.fee.version), nowMs: NOW, decode: okDecode }).failures.length, 1);
  const forged = { ...pointer, manifest: { ...enc.manifest, fee: enc.manifest.shards[0] } };
  assert.equal(checkUniverse({ pointer: forged, chunkRows: rows, nowMs: NOW, decode: okDecode }).failures.length, 1);
  // stale still fails on the sharded path
  assert.ok(checkUniverse({ pointer: { ...pointer, refreshed_at: min(46) }, chunkRows: rows, nowMs: NOW, decode: okDecode }).failures.length > 0);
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

test('replay also compares gross, net and fees within 1e-6', () => {
  const e = mkEdge();
  assert.ok(good(mkEdge({ gross: e.gross + 0.01 })).failures.some((f) => /replay gross/.test(f)));
  assert.ok(good(mkEdge({ net: e.net - 0.01 })).failures.some((f) => /replay net/.test(f)));
  // fees = gross - net; a fee-bearing replay against a zero-fee stored edge differs in net and fees
  const fee = new Map([['t1', () => 0.001], ['t2', () => 0]]);
  const r = checkEdge(mkEdge(), { tokenFeeFn: fee });
  assert.ok(r.failures.some((f) => /replay fees/.test(f)));
  assert.deepEqual(good(mkEdge({ gross: e.gross + 5e-7 })).failures.filter((f) => /replay gross/.test(f)), []);
});

test('tradable must equal net>0 && fee known && !pastEnd && family!=deadline && !belowMin', () => {
  // deadline stored as tradable -> fail
  assert.ok(good(mkEdge({ family: 'deadline' })).failures.some((f) => /tradable/.test(f)));
  // below the venue minimum stored as tradable -> fail
  assert.ok(good(mkEdge({ minOrderShares: 1e9 })).failures.some((f) => /tradable/.test(f)));
  // a positive, fee-known, fresh threshold edge stored as UNtradable with no reason -> fail
  assert.ok(good(mkEdge({ tradable: false, reason: null })).failures.some((f) => /tradable/.test(f)));
  // honest untradable deadline edge passes
  assert.deepEqual(good(mkEdge({ family: 'deadline', tradable: false, reason: 'deadline_unverified' })).failures, []);
  // reason must be the precedence-first one
  assert.ok(good(mkEdge({ family: 'deadline', tradable: false, reason: 'net_not_positive' })).failures.some((f) => /reason/.test(f)));
  assert.deepEqual(good(mkEdge({ minOrderShares: 1e9, tradable: false, reason: 'below_min_order' })).failures, []);
});

test('expectedReason precedence: fee_unknown > past_end_date > deadline_unverified > below_min_order > net_not_positive', () => {
  const base = { family: 'threshold', net: 1, shares: 10, minOrderShares: null, daysToResolution: 5, reason: null };
  assert.equal(expectedReason(base), null);
  assert.equal(expectedReason({ ...base, net: 0 }), 'net_not_positive');
  assert.equal(expectedReason({ ...base, net: 0, minOrderShares: 20 }), 'below_min_order');
  assert.equal(expectedReason({ ...base, net: 0, minOrderShares: 20, family: 'deadline' }), 'deadline_unverified');
  assert.equal(expectedReason({ ...base, family: 'deadline', daysToResolution: 0 }), 'past_end_date');
  assert.equal(expectedReason({ ...base, family: 'deadline', daysToResolution: 0, reason: 'fee_unknown' }), 'fee_unknown');
});

test('row.id must equal edge.id', () => {
  assert.ok(checkEdge(mkEdge(), { tokenFeeFn: feeZero, rowId: 'other' }).failures.some((f) => /row id/.test(f)));
  assert.deepEqual(checkEdge(mkEdge(), { tokenFeeFn: feeZero, rowId: 'abcdef0123456789' }).failures, []);
});

test('classifyProbe: exit-2 "missing" only for PGRST205 / 42P01 / does not exist; bare 404 is an error', () => {
  assert.equal(classifyProbe({ error: null, status: 200 }), 'ok');
  assert.equal(classifyProbe({ error: { code: 'PGRST205', message: 'x' }, status: 404 }), 'missing');
  assert.equal(classifyProbe({ error: { code: '42P01', message: 'x' } }), 'missing');
  assert.equal(classifyProbe({ error: { message: 'relation "public.x" does not exist' } }), 'missing');
  assert.equal(classifyProbe({ error: { message: 'Not Found' }, status: 404 }), 'error');
  assert.equal(classifyProbe({ error: { code: '42501', message: 'denied' } }), 'error');
});

test('classifyDeleteProbe: 42501 denied; success means 0019 not applied; other error is an error', () => {
  assert.equal(classifyDeleteProbe({ error: { code: '42501', message: 'permission denied' } }), 'denied');
  assert.equal(classifyDeleteProbe({ error: null }), 'allowed');
  assert.equal(classifyDeleteProbe({ error: { code: 'XX000', message: 'boom' } }), 'error');
});

test('checkCount: exact count must equal the paged total', () => {
  assert.deepEqual(checkCount('edges_current', 2345, 2345).failures, []);
  assert.equal(checkCount('edges_current', 2345, 1000).failures.length, 1);
  assert.equal(checkCount('edges_current', null, 10).failures.length, 1);
});

test('summaryLine: PASS / FAIL with edges, anchors, universe version', () => {
  assert.equal(summaryLine({ failures: [], edges: 3, anchors: 7, version: 'abc' }), 'PASS (3 edges, 7 anchors, universe vabc)');
  assert.equal(summaryLine({ failures: ['x', 'y'], edges: 3, anchors: 7, version: null }), 'FAIL (2 check(s) failed; 3 edges, 7 anchors, universe vnone)');
});

test('a real detected fee-bearing edge (multi-level) passes every check; deadline + below-min ones too', async () => {
  const { detectEdges } = await import('../core/edges/detect.js');
  const fee = (p) => 0.0137 * p * (1 - p);
  const tokenFeeFn = new Map(['y1', 'n1', 'y2', 'n2'].map((t) => [t, fee]));
  const leg = (n, k) => ({ marketId: `m${n}`, question: `Q${n}`, key: k, yesToken: `y${n}`, noToken: `n${n}`, endDate: '2027-03-31T00:00:00Z' });
  const books = new Map([
    ['y1', { asks: [{ price: '0.401', size: '33.3' }, { price: '0.417', size: '71.9' }], min_order_size: '5' }],
    ['n2', { asks: [{ price: '0.451', size: '50.7' }, { price: '0.463', size: '20' }] }],
    ['n1', { asks: [{ price: '0.401', size: '33.3' }] }], ['y2', { asks: [{ price: '0.451', size: '2' }], min_order_size: 5 }],
  ]);
  const now = new Date('2026-12-01T00:00:00Z');
  const [t] = detectEdges({ family: 'threshold', direction: 'above', eventId: 'e', legs: [leg(1, 1), leg(2, 2)] }, books, { feeFnOf: () => fee, now });
  const [d] = detectEdges({ family: 'deadline', eventId: 'e', legs: [leg(1, 1), leg(2, 2)] }, books, { feeFnOf: () => fee, now });
  assert.equal(t.tradable, true);
  assert.equal(d.reason, 'deadline_unverified');
  for (const e of [t, d]) assert.deepEqual(checkEdge(e, { tokenFeeFn, rowId: e.id, logged: e }).failures, []);
});

// ── deadline allow-list: the gate trusts deadlineVerified only if the stored universe agrees ──
const T0 = Date.parse('2026-11-24T02:14:00Z');
const dlStructure = (over = {}) => ({
  family: 'deadline', eventId: 'e1', rulesWindow: true,
  legs: [
    { marketId: 'm2', key: 1, yesToken: 'y2', noToken: 't2', createdLo: T0, createdHi: T0 }, // earlier deadline (NO)
    { marketId: 'm1', key: 2, yesToken: 't1', noToken: 'n1', createdLo: T0, createdHi: T0 }, // later deadline (YES)
  ], ...over,
});
const dlEdge = (over = {}) => mkEdge({ family: 'deadline', deadlineVerified: true, ...over });

test('expectedReason: verified deadline -> null / below_min_order; unverified or legacy (no flag) -> deadline_unverified', () => {
  const base = { family: 'deadline', daysToResolution: 10, net: 0.1, shares: 10, minOrderShares: null, reason: null };
  assert.equal(expectedReason({ ...base, deadlineVerified: true }), null);
  assert.equal(expectedReason({ ...base, deadlineVerified: true, minOrderShares: 20 }), 'below_min_order');
  assert.equal(expectedReason({ ...base, deadlineVerified: false }), 'deadline_unverified');
  assert.equal(expectedReason(base), 'deadline_unverified');
});

test('legacy deadline edge (no deadlineVerified) stored untradable passes checkEdge', () => {
  assert.deepEqual(good(mkEdge({ family: 'deadline', tradable: false, reason: 'deadline_unverified' })).failures, []);
});

test('verified tradable deadline edge passes with a structure that recomputes the same verdict', () => {
  const structureOf = buildStructureIndex({ structures: [dlStructure()] });
  assert.deepEqual(checkEdge(dlEdge(), { tokenFeeFn: feeZero, structureOf }).failures, []);
  // structure not in this universe version: nothing to recompute, no failure
  assert.deepEqual(checkEdge(dlEdge(), { tokenFeeFn: feeZero, structureOf: new Map() }).failures, []);
});

test('universe recompute disagrees (rulesWindow false) -> exactly one failure naming the recompute', () => {
  const structureOf = buildStructureIndex({ structures: [dlStructure({ rulesWindow: false })] });
  const f = checkEdge(dlEdge(), { tokenFeeFn: feeZero, structureOf }).failures;
  assert.equal(f.length, 1);
  assert.match(f[0], /deadlineVerified true but universe recompute says false/);
});

test('forged deadlineVerified on an old universe structure (no rulesWindow, no creation ranges) fails', () => {
  const old = dlStructure(); delete old.rulesWindow; old.legs.forEach((l) => { delete l.createdLo; delete l.createdHi; });
  const f = checkEdge(dlEdge(), { tokenFeeFn: feeZero, structureOf: buildStructureIndex({ structures: [old] }) }).failures;
  assert.equal(f.length, 1);
  assert.match(f[0], /universe recompute says false/);
});

test('late leg created 11 min after the early leg in the universe -> recompute false -> failure', () => {
  const s = dlStructure(); s.legs[1].createdLo = s.legs[1].createdHi = T0 + 11 * 60_000;
  const f = checkEdge(dlEdge(), { tokenFeeFn: feeZero, structureOf: buildStructureIndex({ structures: [s] }) }).failures;
  assert.equal(f.length, 1);
});

test('legacy deadline edge (no deadlineVerified key) is not recomputed even if the new universe would verify it', () => {
  const legacy = mkEdge({ family: 'deadline', tradable: false, reason: 'deadline_unverified' });
  assert.deepEqual(checkEdge(legacy, { tokenFeeFn: feeZero, structureOf: buildStructureIndex({ structures: [dlStructure()] }) }).failures, []);
});

// ── close grace (R2, 0028) ──
import { checkAbsent, MAX_ABSENT_SCANS } from '../lib/verify-edges-checks.mjs';
test('checkAbsent: 0..2 pass, 3 / negative / non-integer fail; pre-0028 rows (no column) are ignored', () => {
  assert.equal(MAX_ABSENT_SCANS, 2);
  const ok = checkAbsent([{ id: 'a', absent_scans: 0 }, { id: 'b', absent_scans: 1 }, { id: 'c', absent_scans: 2 }, { id: 'd' }]);
  assert.deepEqual(ok.failures, []); assert.equal(ok.absent, 2);
  const bad = checkAbsent([{ id: 'x', absent_scans: 3 }, { id: 'y', absent_scans: -1 }, { id: 'z', absent_scans: 1.5 }]);
  assert.equal(bad.failures.length, 3); assert.match(bad.failures[0], /x: absent_scans 3 outside 0\.\.2/);
});
test('checkEdge absent: a tradable edge whose fee left the universe is not failed (replay skipped); stored invariants still run', () => {
  const unknown = new Map();
  assert.ok(checkEdge(mkEdge(), { tokenFeeFn: unknown }).failures.length > 0);
  const r = checkEdge(mkEdge(), { tokenFeeFn: unknown, absent: true });
  assert.deepEqual(r.failures, []); assert.equal(r.replaySkipped, true);
  const tampered = mkEdge(); tampered.booksSha256 = 'x';
  assert.ok(checkEdge(tampered, { tokenFeeFn: unknown, absent: true }).failures.some((f) => /booksSha256/.test(f)));
});

import { checkDuplicateOpened } from '../lib/verify-edges-checks.mjs';
test('checkDuplicateOpened: two opened for one id in one minute within 48 h fail; other minutes / ids / old ones pass', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const ev = (id, at, kind = 'opened') => ({ edge_id: id, kind, at });
  const ok = checkDuplicateOpened([ev('a', '2026-12-18T11:00:01Z'), ev('a', '2026-12-18T11:01:01Z'), ev('b', '2026-12-18T11:00:30Z'),
    ev('a', '2026-12-18T11:00:40Z', 'resized'), ev('c', '2026-12-15T11:00:00Z'), ev('c', '2026-12-15T11:00:30Z')], now);
  assert.deepEqual(ok.failures, []);
  const bad = checkDuplicateOpened([ev('a', '2026-12-18T11:00:01.5+00:00'), ev('a', '2026-12-18T11:00:59Z')], now);
  assert.equal(bad.failures.length, 1); assert.match(bad.failures[0], /edge a: 2 opened events in minute 2026-12-18T11:00Z/);
});
