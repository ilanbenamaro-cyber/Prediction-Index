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
const ids = (e) => e.markets.map((m) => m.id);
const byQ = (e, frag) => e.markets.find((m) => m.question.includes(frag));

test('rejected-rules board -> null', () => {
  assert.equal(proveLadder(FX.rejected, NOW), null);
});

test('window board: legs created together form the curve, the late leg is created_apart', () => {
  const p = proveLadder(FX.window_split, NOW);
  assert.equal(p.rules_form, 'window');
  assert.equal(p.proven_at, '2026-12-17T12:00:00.000Z');
  assert.deepEqual(p.curve_legs, ['4215003', '4215004', '4215005']); // Mar 2027, Jun 2027, Dec 2027
  assert.deepEqual(p.not_comparable, [{ id: '6907487', reason: 'created_apart' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(p)), p); // plain JSON
});

test('by-form board: legs in deadline order; the leg whose startDate is 10m27s after the others is created_apart', () => {
  const p = proveLadder(FX.by_ladder, NOW); // real data: Dec 2027 leg createdAt 05:52:01, startDate 06:02:27
  assert.equal(p.rules_form, 'by');
  assert.deepEqual(p.curve_legs, ['2690122', '2690123', '2690124', '2690125']);
  assert.deepEqual(p.not_comparable, [{ id: '2690126', reason: 'created_apart' }]);
});

test('larger group wins over higher volume', () => {
  const e = clone(FX.window_majority); // 3 legs together vs 2 together
  for (const m of e.markets) if (['7685007', '7685008'].includes(m.id)) m.volumeNum = 1e9; // DERIVED: huge volume on the pair
  assert.deepEqual(proveLadder(e, NOW).curve_legs, ['7182935', '7182936', '7182937']);
});

test('equal-size groups: the one with more volume wins', () => {
  const e = clone(FX.window_tie); // real: {Dec 22, Dec 31} (earlier, more volume) vs {Jan 15, Jan 31}
  assert.deepEqual(proveLadder(e, NOW).curve_legs, ['7504244', '7504242']);
  for (const m of e.markets) if (['7578195', '7578194'].includes(m.id)) m.volumeNum = 1e6; // DERIVED: Jan pair now bigger
  const p = proveLadder(e, NOW);
  assert.deepEqual(p.curve_legs, ['7578195', '7578194']);
  assert.deepEqual(p.not_comparable.map((x) => x.id).sort(), ['7504242', '7504244']);
});

test('equal-size, equal-volume groups: the earlier-created group wins', () => {
  const e = clone(FX.window_tie);
  for (const m of e.markets) m.volumeNum = 100; // DERIVED: equal volume per leg
  assert.deepEqual(proveLadder(e, NOW).curve_legs, ['7504244', '7504242']); // Dec 1 batch before Dec 4 batch
  for (const m of e.markets) { // DERIVED: shift the Jan pair's creation to before the Dec pair (still one batch)
    if (['7578195', '7578194'].includes(m.id)) { m.createdAt = '2026-11-01T10:00:00Z'; m.startDate = '2026-11-01T10:00:00Z'; }
  }
  assert.deepEqual(proveLadder(e, NOW).curve_legs, ['7578195', '7578194']);
});

test('only one leg verifies with any other -> null', () => {
  const e = clone(FX.window_majority);
  // DERIVED: spread every leg's creation > 10 min from every other
  e.markets.forEach((m, i) => { const t = new Date(Date.parse('2026-11-01T00:00:00Z') + i * 3600e3).toISOString(); m.createdAt = t; m.startDate = t; });
  assert.equal(proveLadder(e, NOW), null);
});

test('end_date_mismatch leg is excluded and named; it cannot bridge groups', () => {
  const p = proveLadder(FX.window_mismatch, NOW); // real: Jan 31 leg has endDate Apr 1
  assert.deepEqual(p.curve_legs, ['7500027', '7500028']); // Feb 28, Mar 31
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
  const prior = { ...p, curve_legs: p.curve_legs.filter((id) => id !== '2690124') }; // DERIVED: proof made before the Jun 2027 leg existed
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
