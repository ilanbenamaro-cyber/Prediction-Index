// test/edges-display-fields.test.js — slugs/titles are optional DISPLAY fields: they ride along on edges and
// calibration signals for Polymarket links, and never change an edge id, a books hash, or a structure verdict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectEdges } from '../core/edges/detect.js';
import { validateEdge } from '../core/edges/validate.js';
import { classifyEventStructure } from '../core/edges/structure.js';
import { ratingConfigOf } from '../core/calibration/category.js';
import { findCandidates } from '../core/calibration/candidates.js';

const leg = (n, extra = {}) => ({
  marketId: `m${n}`, question: `Will X be above ${n * 100} dollars?`, key: n,
  yesToken: `y${n}`, noToken: `n${n}`, endDate: '2027-06-30T00:00:00Z', ...extra,
});
const base = { family: 'threshold', direction: 'above', eventId: 'e1', legs: [leg(1), leg(2)] };
const books = new Map([['y1', { asks: [{ price: '0.42', size: '100' }] }], ['n2', { asks: [{ price: '0.45', size: '100' }] }]]);
const opts = { feeFnOf: () => () => 0, now: Date.parse('2026-12-01T00:00:00Z') };

test('edges: slugs/titles are optional and never change id or books hash', () => {
  const [a] = detectEdges(base, books, opts);
  const [b] = detectEdges({ ...base, eventSlug: 'x-above', eventTitle: 'X above ___?', legs: [leg(1, { slug: 's1' }), leg(2, { slug: 's2' })] }, books, opts);
  assert.equal(a.id, b.id);
  assert.equal(a.booksSha256, b.booksSha256);
  assert.equal(a.eventSlug, undefined);
  assert.equal(a.legs[0].slug, undefined);
  assert.equal(b.eventSlug, 'x-above');
  assert.equal(b.eventTitle, 'X above ___?');
  assert.equal(b.legs[0].slug, 's1');
  assert.deepEqual(validateEdge(a), { ok: true });
  assert.deepEqual(validateEdge(b), { ok: true });
});

test('structure: event slug/title carried, verdict unchanged', () => {
  const mk = (id, q) => ({ id, slug: `slug-${id}`, question: q, description: 'd', resolutionSource: 's', active: true, closed: false, acceptingOrders: true, endDate: '2027-01-01T00:00:00Z', outcomes: '["Yes","No"]', clobTokenIds: [`y${id}`, `n${id}`] });
  const ev = { id: 'e', negRisk: true, markets: [mk('a', 'Will Alice win?'), mk('b', 'Will Bob win?')] };
  const plain = classifyEventStructure(ev);
  const rich = classifyEventStructure({ ...ev, slug: 'who-wins', title: 'Who wins?' });
  assert.equal(plain.family, rich.family);
  assert.equal(plain.eventSlug, undefined);
  assert.equal(rich.eventSlug, 'who-wins');
  assert.equal(rich.eventTitle, 'Who wins?');
  assert.equal(rich.legs[0].slug, 'slug-a');
});

test('calibration candidates carry slugs for links', () => {
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  const live = { 'sports|10|H2': { rate: 0.95, lo: 0.93, hi: 0.966, meanPrice: 0.91, direction: 'over' } };
  const m = { id: 'm1', slug: 'lakers-win', question: 'Lakers win?', endDate: new Date(NOW + 7 * 86_400_000).toISOString(), outcomes: '["Yes", "No"]', volumeNum: 50_000, clobTokenIds: ['y', 'n'], bestAsk: 0.9 };
  const r = findCandidates([{ id: 'e', slug: 'nba-lal-bos', title: 'Lakers vs Celtics', tags: ['NBA'], markets: [m] }], live, { now: NOW, feeFnOfMarket: () => () => 0, feeIndexOf: () => 0 }, ratingConfigOf(null));
  assert.equal(r.candidates[0].slug, 'lakers-win');
  assert.equal(r.candidates[0].eventSlug, 'nba-lal-bos');
  assert.equal(r.candidates[0].eventTitle, 'Lakers vs Celtics');
});
