import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectEdges, canonicalJson, edgeId } from '../core/edges/detect.js';
import { normalizeAsks, walkBasket } from '../core/edges/book.js';
import { createHash } from 'node:crypto';
import { validateEdge } from '../core/edges/validate.js';

const NOW = new Date('2026-12-01T00:00:00Z');
const leg = (n, key, endDate = '2027-03-31T00:00:00Z') => ({ marketId: `m${n}`, question: `Q${n}`, key, yesToken: `y${n}`, noToken: `n${n}`, endDate });
const book = (price, size = 100) => ({ asks: [{ price: String(price), size: String(size) }] });
const zeroFee = () => () => 0;
const opts = { feeFnOf: zeroFee, now: NOW };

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
  // deadline family is gated: detected, stored, shown — never tradable in phase 1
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
  const [e] = detectEdges(threshold(), thrBooks(), { feeFnOf: () => () => 0.1, now: NOW });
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
    const w = walkBasket(e.booksUsed, e.payout, e.legs.map((l) => fee(l.token)), e.maxLevels);
    for (const k of ['shares', 'perShareCost', 'gross', 'net']) assert.equal(w[k], e[k], k);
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

test('deadline family: always untradable deadline_unverified; precedence fee_unknown > past_end_date > deadline_unverified', () => {
  const books = new Map([['n1', book(0.42)], ['y2', book(0.45)]]);
  const [d] = detectEdges(deadline(), books, opts);
  assert.equal(d.tradable, false);
  assert.equal(d.reason, 'deadline_unverified');
  assert.deepEqual(validateEdge(d), { ok: true });
  assert.equal(detectEdges(deadline(), books, { feeFnOf: () => null, now: NOW })[0].reason, 'fee_unknown');
  const past = deadline(); past.legs.forEach((l) => { l.endDate = '2026-11-01T00:00:00Z'; });
  assert.equal(detectEdges(past, books, opts)[0].reason, 'past_end_date');
  // deadline beats below_min_order and net_not_positive
  const small = new Map([['n1', book(0.42, 1)], ['y2', { ...book(0.45, 1), min_order_size: '5' }]]);
  assert.equal(detectEdges(deadline(), small, { feeFnOf: () => () => 0.1, now: NOW })[0].reason, 'deadline_unverified');
  // the same books on a threshold board are tradable
  const [t] = detectEdges(threshold(), thrBooks(), opts);
  assert.equal(t.tradable, true);
  assert.equal(t.reason, null);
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
  assert.equal(detectEdges(threshold(), small, { feeFnOf: () => () => 0.1, now: NOW })[0].reason, 'below_min_order');
});

test('minOrderShares is a required (nullable) schema field', () => {
  const [e] = detectEdges(threshold(), thrBooks(), opts);
  assert.ok('minOrderShares' in e);
  const { minOrderShares, ...bad } = e;
  assert.equal(validateEdge(bad).ok, false);
  assert.equal(validateEdge({ ...e, reason: 'deadline_unverified', tradable: false }).ok, true);
});
