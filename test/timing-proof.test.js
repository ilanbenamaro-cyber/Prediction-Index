import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { proveLadder, reproveLadder } from '../core/timing/proof.js';

// Live gamma events (captured read-only 2026-12-17, trimmed to the fields the code reads; wording verbatim).
// Boards used as captured: window_split (Claude 6: three legs created together, Dec-31-2026 leg created 2 months
// later), window_tie (Grok: two pairs created 3 days apart), window_mismatch (Haiku: the Jan 31 leg's endDate is
// Apr 1), window_majority (GPT Sol: 3 legs together + 2 legs created 19 days later), by_ladder (Catena: five legs, "by" rules,
// the last created 10m27s after the rest by startDate), rejected (Ukraine/Russia: rules fail the allow-list).
// Cases that live data does not hold are DERIVED from those real boards by editing one field; each says which.
const FX = JSON.parse(readFileSync(new URL('./fixtures/timing-proof-live.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-17T12:00:00Z');
const clone = (x) => JSON.parse(JSON.stringify(x));
const cids = (p) => p.curve_legs.map((c) => c.id);
const byQ = (e, frag) => e.markets.find((m) => m.question.includes(frag));

test('rejected-rules board -> null', () => {
  assert.equal(proveLadder(FX.rejected, NOW), null);
});

test('window board: legs created together form the curve, the late leg is created_apart', () => {
  const p = proveLadder(FX.window_split, NOW);
  assert.equal(p.rules_form, 'window');
  assert.equal(p.proven_at, '2026-12-17T12:00:00.000Z');
  assert.deepEqual(cids(p), ['4215003', '4215004', '4215005']); // Mar 2027, Jun 2027, Dec 2027
  assert.deepEqual(p.not_comparable, [{ id: '6907487', reason: 'created_apart' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(p)), p); // plain JSON
});

test('by-form board: legs in deadline order; the leg whose startDate is 10m27s after the others is created_apart', () => {
  const p = proveLadder(FX.by_ladder, NOW); // real data: Dec 2027 leg createdAt 05:52:01, startDate 06:02:27
  assert.equal(p.rules_form, 'by');
  assert.deepEqual(cids(p), ['2690122', '2690123', '2690124', '2690125']);
  assert.deepEqual(p.not_comparable, [{ id: '2690126', reason: 'created_apart' }]);
});

test('larger group wins over higher volume', () => {
  const e = clone(FX.window_majority); // 3 legs together vs 2 together
  for (const m of e.markets) if (['7685007', '7685008'].includes(m.id)) m.volumeNum = 1e9; // DERIVED: huge volume on the pair
  assert.deepEqual(cids(proveLadder(e, NOW)), ['7182935', '7182936', '7182937']);
});

test('equal-size groups: the one with more volume wins', () => {
  const e = clone(FX.window_tie); // real: {Dec 22, Dec 31} (earlier, more volume) vs {Jan 15, Jan 31}
  assert.deepEqual(cids(proveLadder(e, NOW)), ['7504244', '7504242']);
  for (const m of e.markets) if (['7578195', '7578194'].includes(m.id)) m.volumeNum = 1e6; // DERIVED: Jan pair now bigger
  const p = proveLadder(e, NOW);
  assert.deepEqual(cids(p), ['7578195', '7578194']);
  assert.deepEqual(p.not_comparable.map((x) => x.id).sort(), ['7504242', '7504244']);
});

test('equal-size, equal-volume groups: the earlier-created group wins', () => {
  const e = clone(FX.window_tie);
  for (const m of e.markets) m.volumeNum = 100; // DERIVED: equal volume per leg
  assert.deepEqual(cids(proveLadder(e, NOW)), ['7504244', '7504242']); // Dec 1 batch before Dec 4 batch
  for (const m of e.markets) { // DERIVED: shift the Jan pair's creation to before the Dec pair (still one batch)
    if (['7578195', '7578194'].includes(m.id)) { m.createdAt = '2026-11-01T10:00:00Z'; m.startDate = '2026-11-01T10:00:00Z'; }
  }
  assert.deepEqual(cids(proveLadder(e, NOW)), ['7578195', '7578194']);
});

test('only one leg verifies with any other -> null', () => {
  const e = clone(FX.window_majority);
  // DERIVED: spread every leg's creation > 10 min from every other
  e.markets.forEach((m, i) => { const t = new Date(Date.parse('2026-11-01T00:00:00Z') + i * 3600e3).toISOString(); m.createdAt = t; m.startDate = t; });
  assert.equal(proveLadder(e, NOW), null);
});

test('end_date_mismatch leg is excluded and named; it cannot bridge groups', () => {
  const p = proveLadder(FX.window_mismatch, NOW); // real: Jan 31 leg has endDate Apr 1
  assert.deepEqual(cids(p), ['7500027', '7500028']); // Feb 28, Mar 31
  assert.deepEqual(p.not_comparable.find((x) => x.id === '5443474'), { id: '5443474', reason: 'end_date_mismatch' });
  assert.deepEqual(p.not_comparable.find((x) => x.id === '5443473'), { id: '5443473', reason: 'created_apart' });
});

test('reprove unchanged board keeps the proof (proven_at stays)', () => {
  const p = proveLadder(FX.window_split, NOW);
  const r = reproveLadder(FX.window_split, p, NOW + 3600e3);
  assert.deepEqual(r, { proof: p });
});

test('Review Focus 1: a live curve leg whose rules text now fails -> cleared, naming the leg', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  byQ(e, 'September 30, 2027').description += ' This market will resolve to "No" if the token has not launched on the specified date.'; // DERIVED edit
  const r = reproveLadder(e, p, NOW);
  assert.ok(r.cleared && r.cleared.includes('2690125'), r.cleared);
});

test('Review Focus 1: a live curve leg whose endDate moved > 2 days -> cleared', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  byQ(e, 'June 30, 2027').endDate = '2027-09-01T03:59:00Z'; // DERIVED edit
  const r = reproveLadder(e, p, NOW);
  assert.ok(r.cleared && r.cleared.includes('2690124') && r.cleared.includes('end_date_mismatch'), r.cleared);
});

test('Review Focus 1: a live curve leg re-created later (no longer one batch) -> cleared', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  const m = byQ(e, 'March 31, 2027'); m.createdAt = '2026-12-01T00:00:00Z'; m.startDate = '2026-12-01T00:00:00Z'; // DERIVED edit
  assert.ok(reproveLadder(e, p, NOW).cleared);
});

test('Review Focus 2: a new leg that verifies with every curve leg joins in deadline order', () => {
  const full = clone(FX.by_ladder);
  const p = proveLadder(full, NOW);
  const prior = { ...p, curve_legs: p.curve_legs.filter((c) => c.id !== '2690124') }; // DERIVED: proof made before the Jun 2027 leg existed
  const r = reproveLadder(full, prior, NOW + 1000);
  assert.deepEqual(r.proof.curve_legs, p.curve_legs); // Jun 2027 re-inserted between Mar and Sep
  assert.deepEqual(r.proof.not_comparable, p.not_comparable);
  assert.equal(r.proof.proven_at, new Date(NOW + 1000).toISOString());
});

test('Review Focus 2: a new leg created apart is not_comparable and the curve is unchanged', () => {
  const p = proveLadder(FX.window_split, NOW);
  const prior = { ...p, not_comparable: [] }; // DERIVED: proof made before the Dec-31-2026 leg (created 2 months later) existed
  const r = reproveLadder(FX.window_split, prior, NOW + 1000);
  assert.deepEqual(r.proof.curve_legs, p.curve_legs);
  assert.deepEqual(r.proof.not_comparable, [{ id: '6907487', reason: 'created_apart' }]);
  assert.equal(r.proof.proven_at, p.proven_at);
});

test('Review Focus 2: a new leg with unreadable wording is listed and the curve is not cleared', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  const extra = clone(byQ(e, 'December 31, 2026')); // DERIVED: a sixth leg with a different question template
  extra.id = '9999999'; extra.question = 'Will something else entirely launch by 2028?';
  e.markets.push(extra);
  const r = reproveLadder(e, p, NOW);
  assert.deepEqual(r.proof.curve_legs, p.curve_legs);
  assert.deepEqual(r.proof.not_comparable.map((x) => x.id).sort(), ['2690126', '9999999']);
});

test('closed curve legs stay in curve_legs on reprove', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  for (const m of e.markets) if (['2690122', '2690123'].includes(m.id)) { m.closed = true; m.acceptingOrders = false; } // DERIVED: two legs closed
  const r = reproveLadder(e, p, NOW);
  assert.deepEqual(r.proof.curve_legs, p.curve_legs);
});

test('all curve legs closed: proof kept, nothing to re-check', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  for (const m of e.markets) { m.closed = true; m.acceptingOrders = false; }
  assert.deepEqual(reproveLadder(e, p, NOW).proof.curve_legs, p.curve_legs);
});

test('a single remaining live curve leg is still re-checked individually', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  for (const m of e.markets) if (m.id !== '2690125') { m.closed = true; m.acceptingOrders = false; }
  assert.ok(reproveLadder(e, p, NOW).proof);
  byQ(e, 'September 30, 2027').endDate = '2030-01-01T00:00:00Z'; // DERIVED edit
  assert.ok(reproveLadder(e, p, NOW).cleared.includes('2690125'));
});

// ── fix round 1 ──
const MIN = 60_000;
const BASE = Date.parse('2026-12-01T00:00:00Z');
const at = (min) => new Date(BASE + min * MIN).toISOString();
const setCreated = (m, minLo, minHi = minLo) => { m.createdAt = at(minLo); m.startDate = at(minHi); };
/** DERIVED: a clone of a real leg with a new id and deadline date (question + endDate rewritten). */
function legOn(src, id, dateText, endDate) {
  const m = clone(src);
  m.id = id; m.question = m.question.replace(/by [A-Z][a-z]+ \d{1,2}, \d{4}/, `by ${dateText}`); m.endDate = endDate;
  return m;
}

test('R5: the largest group wins where greedy-by-seed would stop short (x,y,a,b,c,d at -4,14,0,3,7,10 min)', () => {
  const e = clone(FX.window_majority);
  const src = e.markets[0];
  const specs = [['x', 'December 18, 2026', '2026-12-19T04:59:00Z', -4], ['y', 'December 25, 2026', '2026-12-26T04:59:00Z', 14],
    ['a', 'December 31, 2026', '2027-01-01T04:59:00Z', 0], ['b', 'January 31, 2027', '2027-02-01T04:59:00Z', 3],
    ['c', 'February 28, 2027', '2027-03-01T04:59:00Z', 7], ['d', 'March 31, 2027', '2027-04-01T03:59:00Z', 10]];
  e.markets = specs.map(([id, d, end, min]) => { const m = legOn(src, id, d, end); setCreated(m, min); return m; }); // spans exactly 10 min = the tolerance
  const p = proveLadder(e, NOW);
  assert.deepEqual(cids(p), ['a', 'b', 'c', 'd']);
  assert.deepEqual(p.not_comparable.map((x) => x.id).sort(), ['x', 'y']);
  assert.deepEqual(p.curve_legs[0], { id: 'a', deadline: '2026-12-31', created: { lo: BASE, hi: BASE } });
});

test('Finding 1: closed curve legs deleted from the event still constrain a new leg (stored evidence)', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  // DERIVED: legs 2690122/3 closed and gone from the event; a new leg created 10:00.1 after the (deleted) first leg's start
  // but inside the tolerance of the two remaining live legs
  e.markets = e.markets.filter((m) => !['2690122', '2690123'].includes(m.id));
  const nl = legOn(byQ(e, 'September 30, 2027'), '777', 'March 31, 2028', '2028-04-01T03:59:00Z');
  const t = Date.parse('2026-06-26T05:52:00.790489Z') + 10 * MIN + 100; // just past 2690122's lo + tolerance
  nl.createdAt = new Date(t).toISOString(); nl.startDate = nl.createdAt;
  e.markets.push(nl);
  const live = e.markets.filter((m) => ['2690124', '2690125'].includes(m.id));
  assert.ok(live.every((m) => t - Math.min(Date.parse(m.createdAt), Date.parse(m.startDate)) <= 10 * MIN)); // fits every LIVE leg
  const r = reproveLadder(e, p, NOW);
  assert.deepEqual(cids(r.proof), ['2690122', '2690123', '2690124', '2690125']);
  assert.ok(r.proof.not_comparable.some((x) => x.id === '777' && x.reason === 'created_apart'));
  // control: the same leg dated inside the tolerance of every stored leg does join
  nl.createdAt = new Date(Date.parse('2026-06-26T05:56:00Z')).toISOString(); nl.startDate = nl.createdAt;
  assert.ok(cids(reproveLadder(e, p, NOW).proof).includes('777'));
});

test('Finding 1: a new leg on an existing curve leg\'s date is not_comparable', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  const dup = legOn(byQ(e, 'September 30, 2027'), '778', 'September 30, 2027', '2027-10-01T03:59:00Z'); // DERIVED
  e.markets.push(dup);
  const r = reproveLadder(e, p, NOW);
  assert.deepEqual(r.proof.curve_legs, p.curve_legs);
  assert.ok(r.proof.not_comparable.some((x) => x.id === '778'));
});

test('Finding 3a: the sole live curve leg\'s rules END changed to another date -> cleared', () => {
  const p = proveLadder(FX.window_majority, NOW);
  const e = clone(FX.window_majority);
  for (const m of e.markets) if (m.id !== '7182936') { m.closed = true; m.acceptingOrders = false; }
  assert.ok(reproveLadder(e, p, NOW).proof); // control, unchanged
  const m = byQ(e, 'January 31, 2027'); // DERIVED: written END that is not the leg's own date
  m.description = m.description.replace('the specified date (ET)', 'February 28, 2027 (ET)');
  const r = reproveLadder(e, p, NOW);
  assert.ok(r.cleared && r.cleared.includes('7182936'), JSON.stringify(r));
});

test('Finding 3b: a live curve leg re-created (creation time moved) -> cleared, also when it is the only live leg', () => {
  const p = proveLadder(FX.window_majority, NOW);
  const e = clone(FX.window_majority);
  for (const m of e.markets) if (m.id !== '7182936') { m.closed = true; m.acceptingOrders = false; }
  const m = byQ(e, 'January 31, 2027'); m.createdAt = '2026-12-10T00:00:00Z'; m.startDate = '2026-12-10T00:00:00Z'; // DERIVED
  const r = reproveLadder(e, p, NOW);
  assert.ok(r.cleared && r.cleared.includes('7182936'), JSON.stringify(r));
});

test('Finding 4: a live curve leg that classification silently drops -> cleared, naming it', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  byQ(e, 'June 30, 2027').outcomes = ['Up', 'Down']; // DERIVED
  const r = reproveLadder(e, p, NOW);
  assert.ok(r.cleared && r.cleared.includes('2690124'), JSON.stringify(r));
});

// ── final review F4: creation-range checks fail closed ──
test('F4: a stored curve leg with no creation range blocks every join (fail closed)', () => {
  const full = clone(FX.by_ladder);
  const p = proveLadder(full, NOW);
  // DERIVED: proof made before the Jun 2027 leg existed; the (closed) first leg's stored range is missing
  const prior = { ...p, curve_legs: p.curve_legs.filter((c) => c.id !== '2690124').map((c) => (c.id === '2690122' ? { ...c, created: null } : c)) };
  for (const m of full.markets) if (m.id === '2690122') { m.closed = true; m.acceptingOrders = false; }
  const r = reproveLadder(full, prior, NOW + 1000);
  assert.deepEqual(cids(r.proof), ['2690122', '2690123', '2690125']);
  assert.ok(r.proof.not_comparable.some((x) => x.id === '2690124' && x.reason === 'created_apart'), JSON.stringify(r.proof.not_comparable));
  // control: with the stored range present the same leg joins
  const ok = reproveLadder(full, { ...p, curve_legs: p.curve_legs.filter((c) => c.id !== '2690124') }, NOW + 1000);
  assert.ok(cids(ok.proof).includes('2690124'));
});

test('F4: a live curve leg whose stored creation range is missing -> cleared (fail closed)', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const prior = { ...p, curve_legs: p.curve_legs.map((c) => (c.id === '2690123' ? { ...c, created: null } : c)) }; // DERIVED
  const r = reproveLadder(FX.by_ladder, prior, NOW);
  assert.ok(r.cleared && r.cleared.includes('2690123'), JSON.stringify(r));
});

test('F3: with no live curve leg, a new live leg cannot be shown comparable -> created_apart, never unparsed', () => {
  const p = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  for (const m of e.markets) { m.closed = true; m.acceptingOrders = false; }
  const nl = legOn(byQ(e, 'September 30, 2027'), '880', 'March 31, 2028', '2028-04-01T03:59:00Z'); // DERIVED
  nl.closed = false; nl.acceptingOrders = true; nl.active = true;
  e.markets.push(nl);
  const r = reproveLadder(e, p, NOW);
  assert.deepEqual(r.proof.curve_legs, p.curve_legs);
  assert.deepEqual(r.proof.not_comparable, [{ id: '880', reason: 'created_apart' }]);
});
