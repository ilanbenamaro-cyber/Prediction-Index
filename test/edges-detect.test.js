import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectEdges, canonicalJson, edgeId, deadlinePairVerified, DEADLINE_CREATION_TOLERANCE_MS } from '../core/edges/detect.js';
import { normalizeAsks, walkBasketTopUp } from '../core/edges/book.js';
import { createHash } from 'node:crypto';
import { validateEdge } from '../core/edges/validate.js';

const NOW = new Date('2026-12-01T00:00:00Z');
const leg = (n, key, endDate = '2027-03-31T00:00:00Z') => ({ marketId: `m${n}`, question: `Q${n}`, key, yesToken: `y${n}`, noToken: `n${n}`, endDate });
const book = (price, size = 100) => ({ asks: [{ price: String(price), size: String(size) }] });
const zeroFee = () => () => 0;
const opts = { feeFnOf: zeroFee, now: NOW };
// PR 4.2: a heavy but formula-shaped fee (rate 0.2). On 0.42 + 0.45 the top-up still delivers (gross > 0: 0.42/0.884 +
// 0.45/0.89 = 0.981 < 1) but the USDC fee on the topped-up order removes the edge (net_not_positive). A flat per-share
// fee (the pre-4.2 tests used 0.1) has no share-model equivalent: as shares it would be 0.1/p of each share.
const fee20 = () => (p) => 0.2 * p * (1 - p);

const deadline = () => ({ family: 'deadline', eventId: 'e1', legs: [leg(1, 1, '2027-03-31T00:00:00Z'), leg(2, 2, '2027-06-30T00:00:00Z')] });
// threshold above: YES on low (leg 1) + NO on high (leg 2)
const threshold = () => ({ family: 'threshold', eventId: 'e2', direction: 'above', legs: [leg(1, 10), leg(2, 20)] });
const thrBooks = (a = book(0.42), b = book(0.45)) => new Map([['y1', a], ['n2', b]]);

test('deadline contradiction is found', () => {
  const books = new Map([['n1', book(0.42)], ['y2', book(0.45)]]);
  const edges = detectEdges(deadline(), books, opts);
  assert.equal(edges.length, 1);
  const e = edges[0];
  assert.deepEqual(e.legs.map((l) => [l.marketId, l.side]), [['m2', 'YES'], ['m1', 'NO']]);
  assert.equal(e.perShareCost, 0.87);
  assert.equal(e.netPerShare, 0.13);
  // without allow-list evidence the deadline family stays gated: detected, stored, shown, not tradable
  assert.equal(e.tradable, false);
  assert.equal(e.reason, 'deadline_unverified');
  assert.equal(e.computedAt, NOW.toISOString());
  assert.ok(e.daysToResolution > 100 && e.annualized > 0);
});

test('consistent board yields no edge', () => {
  const books = new Map([['n1', book(0.60)], ['y2', book(0.55)]]);
  assert.deepEqual(detectEdges(deadline(), books, opts), []);
});

test('fee unknown -> tradable false, reason fee_unknown', () => {
  const books = new Map([['n1', book(0.42)], ['y2', book(0.45)]]);
  const [e] = detectEdges(deadline(), books, { feeFnOf: () => null, now: NOW });
  assert.equal(e.tradable, false);
  assert.equal(e.reason, 'fee_unknown');
});

test('fees above the gap -> tradable false, reason net_not_positive', () => {
  const [e] = detectEdges(threshold(), thrBooks(), { feeFnOf: fee20, now: NOW });
  assert.equal(e.tradable, false);
  assert.equal(e.reason, 'net_not_positive');
});

test('missing book on one leg -> no edge', () => {
  assert.deepEqual(detectEdges(deadline(), new Map([['n1', book(0.42)]]), opts), []);
  assert.deepEqual(detectEdges(deadline(), new Map([['n1', book(0.42)], ['y2', { asks: [] }]]), opts), []);
});

test("threshold 'below' pairs the right sides", () => {
  const s = { family: 'threshold', eventId: 'e2', direction: 'below', legs: [leg(1, 10), leg(2, 20)] };
  // below: YES on high (leg 2) + NO on low (leg 1)
  const books = new Map([['y2', book(0.3)], ['n1', book(0.3)]]);
  const [e] = detectEdges(s, books, opts);
  assert.deepEqual(e.legs.map((l) => [l.marketId, l.side]), [['m2', 'YES'], ['m1', 'NO']]);
  const sa = { ...s, direction: 'above' };
  const booksA = new Map([['y1', book(0.3)], ['n2', book(0.3)]]);
  const [ea] = detectEdges(sa, booksA, opts);
  assert.deepEqual(ea.legs.map((l) => [l.marketId, l.side]), [['m1', 'YES'], ['m2', 'NO']]);
});

test('exclusive NO basket of 4 legs at 0.70 each -> payout 3, perShareCost 2.80', () => {
  const s = { family: 'exclusive', eventId: 'e3', legs: [1, 2, 3, 4].map((n) => leg(n, n)) };
  const books = new Map([1, 2, 3, 4].map((n) => [`n${n}`, book(0.7)]));
  const [e] = detectEdges(s, books, opts);
  assert.equal(e.payout, 3);
  assert.equal(e.perShareCost, 2.8);
  assert.equal(e.legs.length, 4);
});

test('exclusive basket skips a leg with empty NO asks and uses payout k - 1', () => {
  const s = { family: 'exclusive', eventId: 'e3', legs: [1, 2, 3, 4].map((n) => leg(n, n)) };
  const books = new Map([['n1', book(0.6)], ['n2', book(0.6)], ['n3', book(0.6)], ['n4', { asks: [] }]]);
  const [e] = detectEdges(s, books, opts);
  assert.equal(e.payout, 2);
  assert.equal(e.legs.length, 3);
  assert.ok(e.legs.every((l) => l.marketId !== 'm4'));
  // k < 2 -> no edge
  assert.deepEqual(detectEdges(s, new Map([['n1', book(0.3)]]), opts), []);
});

test('edgeId is stable across leg order', () => {
  const a = [{ token: 'a', side: 'YES' }, { token: 'b', side: 'NO' }];
  assert.equal(edgeId('deadline', 'e', a), edgeId('deadline', 'e', [...a].reverse()));
  assert.match(edgeId('deadline', 'e', a), /^[0-9a-f]{16}$/);
});

test('booksSha256 changes when one level changes', () => {
  const b1 = new Map([['n1', book(0.42)], ['y2', book(0.45)]]);
  const b2 = new Map([['n1', book(0.42)], ['y2', book(0.46)]]);
  const [e1] = detectEdges(deadline(), b1, opts);
  const [e2] = detectEdges(deadline(), b2, opts);
  assert.notEqual(e1.booksSha256, e2.booksSha256);
});

test('canonicalJson sorts keys, no whitespace', () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), '{"a":[{"c":3,"d":2}],"b":1}');
});

test('every returned edge passes validateEdge; missing booksSha256 fails', () => {
  const books = new Map([['n1', book(0.42)], ['y2', book(0.45)]]);
  const [e] = detectEdges(deadline(), books, opts);
  assert.deepEqual(validateEdge(e), { ok: true });
  const { booksSha256, ...bad } = e;
  const r = validateEdge(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length > 0);
});

test('any leg with missing/unparseable endDate -> daysToResolution and annualized null', () => {
  const books = new Map([['n1', book(0.42)], ['y2', book(0.45)]]);
  for (const bad of [null, undefined, 'not-a-date']) {
    const s = deadline();
    s.legs[0].endDate = bad;
    const [e] = detectEdges(s, books, opts);
    assert.equal(e.daysToResolution, null);
    assert.equal(e.annualized, null);
    assert.deepEqual(validateEdge(e), { ok: true });
  }
});

test('replay of booksUsed reproduces the edge and the hash (deadline + exclusive)', () => {
  const fee = (t) => (p) => 0.01 * p * (1 - p) + (t.length % 2) * 0;
  const o = { feeFnOf: fee, now: NOW };
  const ex = { family: 'exclusive', eventId: 'e3', legs: [1, 2, 3].map((n) => leg(n, n)) };
  const cases = [
    [deadline(), new Map([['n1', book(0.42)], ['y2', book(0.45)]])],
    [ex, new Map([1, 2, 3].map((n) => [`n${n}`, book(0.6)]))],
  ];
  for (const [s, books] of cases) {
    const [e] = detectEdges(s, books, o);
    assert.ok(e);
    const w = walkBasketTopUp(e.booksUsed, e.payout, e.legs.map((l) => fee(l.token)), e.maxLevels);
    for (const k of ['shares', 'perShareCost', 'gross', 'net', 'netUsdcFee', 'netShareFee']) assert.equal(w[k], e[k], k);
    assert.deepEqual(w.legShares, e.legShares);
    assert.equal(e.feeModel, 'worst_of_two_topup');
    assert.equal(createHash('sha256').update(canonicalJson(e.booksUsed)).digest('hex'), e.booksSha256);
  }
});

test('booksUsed[i] is the touched prefix of the book of legs[i].token', () => {
  const books = new Map([
    ['n1', { asks: [{ price: '0.40', size: '50' }, { price: '0.43', size: '100' }, { price: '0.90', size: '100' }] }],
    ['y2', { asks: [{ price: '0.45', size: '80' }, { price: '0.46', size: '100' }, { price: '0.70', size: '10' }] }],
  ]);
  const [e] = detectEdges(deadline(), books, opts);
  // walk consumes into the second level on both legs
  assert.ok(e.shares > 80);
  assert.ok(e.booksUsed.every((b) => b.length >= 2));
  e.legs.forEach((l, i) => {
    const full = normalizeAsks(books.get(l.token));
    assert.deepEqual(e.booksUsed[i], full.slice(0, e.booksUsed[i].length));
  });
});

test('past_end_date: past -> untradable, future -> tradable, fee_unknown wins, schema accepts', () => {
  const books = thrBooks();
  const HOUR = 3600000;
  const withEnd = (ms) => { const s = threshold(); s.legs[0].endDate = new Date(NOW.getTime() + ms).toISOString(); s.legs[1].endDate = s.legs[0].endDate; return s; };
  const [past] = detectEdges(withEnd(-HOUR), books, opts);
  assert.equal(past.tradable, false);
  assert.equal(past.reason, 'past_end_date');
  assert.deepEqual(validateEdge(past), { ok: true });
  const [fut] = detectEdges(withEnd(HOUR), books, opts);
  assert.equal(fut.tradable, true);
  assert.equal(fut.reason, null);
  const [fu] = detectEdges(withEnd(-HOUR), books, { feeFnOf: () => null, now: NOW });
  assert.equal(fu.reason, 'fee_unknown');
  const nullEnd = threshold(); nullEnd.legs[0].endDate = null;
  assert.equal(detectEdges(nullEnd, books, opts)[0].tradable, true);
});

test('deadline family (no allow-list fields): untradable deadline_unverified; precedence fee_unknown > past_end_date > deadline_unverified', () => {
  const books = new Map([['n1', book(0.42)], ['y2', book(0.45)]]);
  const [d] = detectEdges(deadline(), books, opts);
  assert.equal(d.tradable, false);
  assert.equal(d.reason, 'deadline_unverified');
  assert.equal(d.deadlineVerified, false);
  assert.deepEqual(validateEdge(d), { ok: true });
  assert.equal(detectEdges(deadline(), books, { feeFnOf: () => null, now: NOW })[0].reason, 'fee_unknown');
  const past = deadline(); past.legs.forEach((l) => { l.endDate = '2026-11-01T00:00:00Z'; });
  assert.equal(detectEdges(past, books, opts)[0].reason, 'past_end_date');
  // unverified deadline beats below_min_order and net_not_positive
  const small = new Map([['n1', book(0.42, 1)], ['y2', { ...book(0.45, 1), min_order_size: '5' }]]);
  assert.equal(detectEdges(deadline(), small, { feeFnOf: fee20, now: NOW })[0].reason, 'deadline_unverified');
  // the same books on a threshold board are tradable, and threshold edges carry no deadlineVerified
  const [t] = detectEdges(threshold(), thrBooks(), opts);
  assert.equal(t.tradable, true);
  assert.equal(t.reason, null);
  assert.equal('deadlineVerified' in t, false);
});

// allow-list (design notes/2026-12-deadline-allowlist-design-review.md): rulesWindow + creation order per pair
const T0 = Date.parse('2026-11-24T02:14:00Z');
const MIN = 60_000;
const allowed = ({ rulesWindow = true, early = [T0, T0], late = [T0, T0] } = {}) => {
  const s = deadline();
  s.rulesWindow = rulesWindow;
  [s.legs[0].createdLo, s.legs[0].createdHi] = early; // leg 1 = earlier deadline (NO side)
  [s.legs[1].createdLo, s.legs[1].createdHi] = late;  // leg 2 = later deadline (YES side)
  return s;
};
const dlBooks = () => new Map([['n1', book(0.42)], ['y2', book(0.45)]]);

test('verified deadline pair (window rules, same-batch creation) is tradable', () => {
  const [d] = detectEdges(allowed(), dlBooks(), opts);
  assert.equal(d.deadlineVerified, true);
  assert.equal(d.tradable, true);
  assert.equal(d.reason, null);
  assert.deepEqual(validateEdge(d), { ok: true });
  // the allow-list never changes identity or the books hash
  const [u] = detectEdges(deadline(), dlBooks(), opts);
  assert.equal(d.id, u.id);
  assert.equal(d.booksSha256, u.booksSha256);
});

test('creation order: later-deadline leg created 5 min after the early one -> verified; 11 min -> unverified', () => {
  assert.equal(detectEdges(allowed({ late: [T0 + 5 * MIN, T0 + 5 * MIN] }), dlBooks(), opts)[0].deadlineVerified, true);
  const [d] = detectEdges(allowed({ late: [T0 + 11 * MIN, T0 + 11 * MIN] }), dlBooks(), opts);
  assert.equal(d.deadlineVerified, false);
  assert.equal(d.reason, 'deadline_unverified');
  // the bound is on the late leg's MAX vs the early leg's MIN (conservative)
  assert.equal(detectEdges(allowed({ early: [T0, T0 + 20 * MIN], late: [T0 + 9 * MIN, T0 + 11 * MIN] }), dlBooks(), opts)[0].deadlineVerified, false);
  assert.equal(detectEdges(allowed({ late: [T0 + 10 * MIN, T0 + 10 * MIN] }), dlBooks(), opts)[0].deadlineVerified, true);
});

// final review: rules can anchor on the state "at market creation" (live Lebanon emergency board), so legs must be
// created in ONE batch — a later-deadline leg created earlier is not a safe superset either.
test('creation order is symmetric: legs created a day apart in EITHER order -> unverified; 9 min early -> verified', () => {
  assert.equal(detectEdges(allowed({ late: [T0 - 1440 * MIN, T0 - 1440 * MIN] }), dlBooks(), opts)[0].deadlineVerified, false);
  assert.equal(detectEdges(allowed({ late: [T0 - 9 * MIN, T0 - 9 * MIN] }), dlBooks(), opts)[0].deadlineVerified, true);
  assert.equal(detectEdges(allowed({ late: [T0 - 11 * MIN, T0] }), dlBooks(), opts)[0].deadlineVerified, false);
});

test('unverified: rulesWindow false, missing creation range, or an old structure without allow-list fields', () => {
  assert.equal(detectEdges(allowed({ rulesWindow: false }), dlBooks(), opts)[0].reason, 'deadline_unverified');
  assert.equal(detectEdges(allowed({ early: [null, null] }), dlBooks(), opts)[0].reason, 'deadline_unverified');
  assert.equal(detectEdges(allowed({ late: [T0, null] }), dlBooks(), opts)[0].reason, 'deadline_unverified');
  const old = deadline(); old.legs.forEach((l) => { l.createdLo = T0; l.createdHi = T0; }); // no rulesWindow
  assert.equal(detectEdges(old, dlBooks(), opts)[0].deadlineVerified, false);
});

test('verified deadline falls through to below_min_order / net_not_positive; fee_unknown still first', () => {
  const small = new Map([['n1', book(0.42, 1)], ['y2', { ...book(0.45, 1), min_order_size: '5' }]]);
  assert.equal(detectEdges(allowed(), small, opts)[0].reason, 'below_min_order');
  assert.equal(detectEdges(allowed(), dlBooks(), { feeFnOf: () => null, now: NOW })[0].reason, 'fee_unknown');
  const thin = new Map([['n1', book(0.42)], ['y2', book(0.45)]]);
  assert.equal(detectEdges(allowed(), thin, { feeFnOf: fee20, now: NOW })[0].reason, 'net_not_positive');
});

test('deadlinePairVerified + tolerance constant are exported for the gate', () => {
  assert.equal(DEADLINE_CREATION_TOLERANCE_MS, 600000);
  const s = allowed();
  assert.equal(deadlinePairVerified(s, s.legs[1], s.legs[0]), true);
  assert.equal(deadlinePairVerified({ ...s, rulesWindow: false }, s.legs[1], s.legs[0]), false);
});

test('minimum order size: 0.89 shares vs min 5 -> below_min_order; enough size -> tradable', () => {
  const [lo] = detectEdges(threshold(), thrBooks(book(0.42, 0.89), { ...book(0.45, 100), min_order_size: '5' }), opts);
  assert.equal(lo.shares, 0.89);
  assert.equal(lo.minOrderShares, 5);
  assert.equal(lo.tradable, false);
  assert.equal(lo.reason, 'below_min_order');
  assert.deepEqual(validateEdge(lo), { ok: true });
  const [ok] = detectEdges(threshold(), thrBooks({ ...book(0.42, 100), min_order_size: 5 }, { ...book(0.45, 100), min_order_size: '1' }), opts);
  assert.equal(ok.minOrderShares, 5);
  assert.equal(ok.tradable, true);
  assert.equal(ok.reason, null);
  // missing / invalid min ignored; none valid -> null
  const [none] = detectEdges(threshold(), thrBooks({ ...book(0.42, 0.5), min_order_size: 'abc' }, book(0.45, 100)), opts);
  assert.equal(none.minOrderShares, null);
  assert.equal(none.tradable, true);
  assert.deepEqual(validateEdge(none), { ok: true });
  // precedence: fee_unknown and past_end_date beat below_min_order; below_min_order beats net_not_positive
  const small = thrBooks(book(0.42, 0.89), { ...book(0.45, 100), min_order_size: '5' });
  assert.equal(detectEdges(threshold(), small, { feeFnOf: () => null, now: NOW })[0].reason, 'fee_unknown');
  const past = threshold(); past.legs.forEach((l) => { l.endDate = '2026-11-01T00:00:00Z'; });
  assert.equal(detectEdges(past, small, opts)[0].reason, 'past_end_date');
  assert.equal(detectEdges(threshold(), small, { feeFnOf: fee20, now: NOW })[0].reason, 'below_min_order');
});

test('minOrderShares is a required (nullable) schema field', () => {
  const [e] = detectEdges(threshold(), thrBooks(), opts);
  assert.ok('minOrderShares' in e);
  const { minOrderShares, ...bad } = e;
  assert.equal(validateEdge(bad).ok, false);
  assert.equal(validateEdge({ ...e, reason: 'deadline_unverified', tradable: false }).ok, true);
});
