// test/deadline-cdf-routing.test.js — Task 5: the router tries the ladder proof before every other
// multi-leg shape; the proof is sticky (read back from the prior record's derived.timing.basis);
// a cleared or throwing proof falls back to the old route loudly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { marketShapeFromEvent, marketShapeFromMarkets, parseClobTokenIds, deadlineCdfMetaFromEvent } from '../core/fetch.js';
import { proveLadder } from '../core/timing/proof.js';
import { computeMarketRecord, buildMinimalResolvedRecord } from '../lib/compute.mjs';
import { validateRecord } from '../core/validate.js';
import { writeRecord } from '../lib/cache.mjs';

// Live gamma events (see test/timing-proof.test.js). by_ladder = Catena: five "by" legs, the last created 10m27s
// after the others (created_apart); rejected = rules fail the allow-list (never proves).
const FX = JSON.parse(readFileSync(new URL('./fixtures/timing-proof-live.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-17T12:00:00Z');
const clone = (x) => JSON.parse(JSON.stringify(x));
const CURVE = ['2690122', '2690123', '2690124', '2690125'];

/** Capture console[level] calls during fn (sync or async). */
async function capture(level, fn) {
  const orig = console[level];
  const lines = [];
  console[level] = (...a) => { lines.push(a.join(' ')); };
  try { return { out: await fn(), lines }; } finally { console[level] = orig; }
}

/** Stub global fetch: gamma → [event]; CLOB midpoints/prices/last-trade from per-YES-token maps. */
async function withNet(event, fn, { mid = null, book = null, last = {} } = {}) {
  const yes = event.markets.map((m) => parseClobTokenIds(m)?.[0]).filter(Boolean);
  const midMap = mid ?? Object.fromEntries(yes.map((t, i) => [t, String(0.1 + 0.1 * i)]));
  const bookMap = book ?? Object.fromEntries(yes.map((t, i) => [t, { BUY: String(0.09 + 0.1 * i), SELL: String(0.11 + 0.1 * i) }]));
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    let body;
    if (u.startsWith('https://gamma-api.polymarket.com/events')) body = [event];
    else if (u.endsWith('/midpoints')) body = midMap;
    else if (u.endsWith('/prices')) body = bookMap;
    else if (u.includes('/last-trade-price')) body = last[new URL(u).searchParams.get('token_id')] ?? { price: null };
    else throw new Error(`unexpected fetch ${u}`);
    return { ok: true, status: 200, statusText: 'OK', json: async () => body };
  };
  try { return await fn(); } finally { globalThis.fetch = orig; }
}

/** DERIVED from by_ladder: the same board worded as a bare "hit $150k by <date>" ladder (every leg $-worded). */
function dollarLadder() {
  const e = clone(FX.by_ladder);
  e.slug = 'bitcoin-150k-by';
  for (const m of e.markets) m.question = m.question.replace('Will Catena launch a token by', 'Will Bitcoin hit $150k by');
  return e;
}

// ── marketShapeFromEvent ──────────────────────────────────────────────────────────────────────

test('proven bare "hit $150k by" ladder routes deadline_cdf BEFORE survival', () => {
  const e = dollarLadder();
  assert.equal(marketShapeFromMarkets(e.markets), 'categorical'); // the text-only route (1.17.0: a date-only $ ladder is never survival)
  const { shape, proof } = marketShapeFromEvent(e, null, NOW);
  assert.equal(shape, 'deadline_cdf');
  assert.deepEqual(proof.curve_legs.map((c) => c.id), CURVE);
});

test('unproven board → exactly the shape marketShapeFromMarkets gives, no proof', () => {
  const e = FX.rejected;
  const r = marketShapeFromEvent(e, null, NOW);
  assert.deepEqual(r, { shape: marketShapeFromMarkets(e.markets) });
});

test('single-leg and empty boards keep today\'s behaviour (binary / throw)', () => {
  assert.deepEqual(marketShapeFromEvent({ markets: [FX.by_ladder.markets[0]] }, null, NOW), { shape: 'binary' });
  assert.throws(() => marketShapeFromEvent({ markets: [] }, null, NOW), /no markets/i);
});

test('sticky: a prior proof is re-proven (not proven afresh) — routes even when a fresh proof would fail', () => {
  const prior = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  // DERIVED: three of the four curve legs have closed; a fresh proof needs >= 2 live legs and fails
  for (const m of e.markets) if (['2690122', '2690123', '2690124'].includes(m.id)) { m.closed = true; m.acceptingOrders = false; }
  assert.equal(proveLadder(e, NOW), null);
  const { shape, proof } = marketShapeFromEvent(e, prior, NOW);
  assert.equal(shape, 'deadline_cdf');
  assert.deepEqual(proof.curve_legs, prior.curve_legs);
});

test('reprove cleared → old route + exactly one [timing-proof] cleared warn', async () => {
  const prior = proveLadder(FX.by_ladder, NOW);
  const e = clone(FX.by_ladder);
  e.slug = 'catena-token';
  // DERIVED: Polymarket moved a live curve leg's date after the proof
  const m = e.markets.find((x) => x.id === '2690123');
  m.question = 'Will Catena launch a token by April 30, 2027?';
  m.endDate = '2027-05-01T03:59:00Z';
  const { out, lines } = await capture('warn', () => marketShapeFromEvent(e, prior, NOW));
  assert.deepEqual(out, { shape: marketShapeFromMarkets(e.markets) });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[timing-proof\] cleared/);
  assert.match(lines[0], /catena-token/);
});

test('a proof that THROWS never breaks compute: old route + a loud [timing-proof] error naming the slug', async () => {
  const e = clone(FX.by_ladder);
  e.slug = 'catena-token';
  const broken = { rules_form: 'by', proven_at: '2026-12-01T00:00:00.000Z' }; // no curve_legs → reproveLadder throws
  const { out, lines } = await capture('error', () => marketShapeFromEvent(e, broken, NOW));
  assert.deepEqual(out, { shape: marketShapeFromMarkets(e.markets) });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[timing-proof\] error/);
  assert.match(lines[0], /catena-token/);
});

// ── computeMarketRecord ───────────────────────────────────────────────────────────────────────

test('computeMarketRecord: proven OPEN ladder → valid deadline_cdf record (curve + not_comparable legs only)', async () => {
  const { record, lifecycle, config, writeReplace } = await withNet(FX.by_ladder, () => computeMarketRecord({ id: 'catena', prior: null }));
  validateRecord(record);
  const d = record.snapshot.derived;
  assert.equal(d.kind, 'deadline_cdf');
  assert.equal(config.kind, 'deadline_cdf');
  assert.equal(lifecycle.state, 'OPEN');
  assert.equal(writeReplace, false);
  assert.deepEqual(d.legs.map((l) => l.id), CURVE);
  assert.deepEqual(d.not_comparable.map((n) => [n.id, n.reason]), [['2690126', 'created_apart']]);
  assert.equal(record.snapshot.raw_inputs.length, 5);
  for (const r of record.snapshot.raw_inputs) { // D2: supplementary fields never enter raw_inputs
    assert.equal('market_id' in r, false);
    assert.equal('settled' in r, false);
  }
  // R11: basis carries the read-back proof fields; not_comparable lives once, in derived
  const b = d.timing.basis;
  assert.equal(b.rules_form, 'by');
  assert.deepEqual(b.curve_legs.map((c) => c.id), CURVE);
  assert.equal(typeof b.proven_at, 'string');
  assert.equal('not_comparable' in b, false);
  assert.equal(b.legs_total, 4);
});

test('Review Focus 4: prior categorical nested_deadline record + now-proven event → deadline_cdf', async () => {
  const prior = { snapshot: { derived: { kind: 'categorical', exclusivity: { verdict: 'nested_deadline' } } } };
  const { record } = await withNet(FX.by_ladder, () => computeMarketRecord({ id: 'catena', prior }));
  assert.equal(record.snapshot.derived.kind, 'deadline_cdf');
});

test('sticky end to end: the prior deadline_cdf record\'s basis keeps the board routed after legs close', async () => {
  const first = (await withNet(FX.by_ladder, () => computeMarketRecord({ id: 'catena', prior: null }))).record;
  const e = clone(FX.by_ladder);
  const closed = ['2690122', '2690123', '2690124'];
  for (const m of e.markets) if (closed.includes(m.id)) { m.closed = true; m.acceptingOrders = false; }
  const last = Object.fromEntries(e.markets.filter((m) => closed.includes(m.id))
    .map((m, i) => [parseClobTokenIds(m)[0], { price: String(0.12 + 0.1 * i), side: 'buy' }]));
  const { record } = await withNet(e, () => computeMarketRecord({ id: 'catena', prior: first }), { last });
  validateRecord(record);
  const d = record.snapshot.derived;
  assert.equal(d.kind, 'deadline_cdf');
  assert.deepEqual(d.legs.map((l) => l.id), CURVE);
  assert.deepEqual(d.legs.slice(0, 3).map((l) => l.midpoint_source), ['last_trade', 'last_trade', 'last_trade']);
  assert.deepEqual(d.timing.basis.curve_legs, first.snapshot.derived.timing.basis.curve_legs);
});

test('an unproven board routes exactly as before (categorical record, no deadline_cdf)', async () => {
  const { record } = await withNet(FX.rejected, () => computeMarketRecord({ id: 'ukr', prior: null }));
  assert.equal(record.snapshot.derived.kind, 'categorical');
});

// ── RESOLVED ──────────────────────────────────────────────────────────────────────────────────

/** DERIVED from by_ladder: every leg resolved; No on Dec 31 2026, Yes from Mar 31 2027 on. */
function resolvedLadder() {
  const e = clone(FX.by_ladder);
  e.markets.forEach((m, i) => {
    m.closed = true; m.acceptingOrders = false; m.umaResolutionStatus = 'resolved';
    m.outcomePrices = i === 0 ? '["0", "1"]' : '["1", "0"]';
  });
  return e;
}

test('RESOLVED, no prior: buildMinimalDeadlineCdf → valid record with happened', () => {
  const proof = proveLadder(FX.by_ladder, NOW);
  const meta = deadlineCdfMetaFromEvent(resolvedLadder(), proof);
  const { record, lifecycle, config } = buildMinimalResolvedRecord('deadline_cdf', meta, 'catena');
  validateRecord(record);
  const d = record.snapshot.derived;
  assert.equal(lifecycle.state, 'RESOLVED');
  assert.equal(config.kind, 'deadline_cdf');
  assert.equal(d.kind, 'deadline_cdf');
  assert.deepEqual(d.happened, { by: '2027-03-31' });
  assert.equal(d.freshness.final, true);
  assert.deepEqual(d.legs.map((l) => l.settled), ['no', 'yes', 'yes', 'yes']);
});

test('RESOLVED, no leg parseable → clean 409', () => {
  const proof = proveLadder(FX.by_ladder, NOW);
  const e = resolvedLadder();
  for (const m of e.markets) m.outcomePrices = null;
  assert.throws(() => buildMinimalResolvedRecord('deadline_cdf', deadlineCdfMetaFromEvent(e, proof), 'catena'), (err) => err.code === 409);
});

test('computeMarketRecord: RESOLVED with a prior deadline_cdf record → settled deadline_cdf record, new fetched_at', async () => {
  const first = (await withNet(FX.by_ladder, () => computeMarketRecord({ id: 'catena', prior: null }))).record;
  const { record, lifecycle, writeReplace } = await withNet(resolvedLadder(), () => computeMarketRecord({ id: 'catena', prior: first }));
  validateRecord(record);
  assert.equal(lifecycle.state, 'RESOLVED');
  assert.equal(writeReplace, false);
  assert.equal(record.snapshot.derived.kind, 'deadline_cdf');
  assert.deepEqual(record.snapshot.derived.happened, { by: '2027-03-31' });
});

// ── cache + schema ────────────────────────────────────────────────────────────────────────────

test('writeRecord: markets.kind passes through as deadline_cdf (needs migration 0022)', async () => {
  const { record, lifecycle, config } = await withNet(FX.by_ladder, () => computeMarketRecord({ id: 'catena', prior: null }));
  const rows = {};
  const client = { from: (t) => (t === 'markets'
    ? { upsert: async (row) => { rows.market = row; return { error: null }; } }
    : { upsert: (row) => { rows.snap = row; return { select: async () => ({ data: [row], error: null }) }; } }) };
  await writeRecord('catena', record, lifecycle, config, { client });
  assert.equal(rows.market.kind, 'deadline_cdf');
  assert.equal(rows.snap.record, record);
});

test('schema: basis must carry rules_form, proven_at and curve_legs (the sticky read-back)', async () => {
  const { record } = await withNet(FX.by_ladder, () => computeMarketRecord({ id: 'catena', prior: null }));
  for (const f of ['rules_form', 'proven_at', 'curve_legs']) {
    const r = clone(record);
    delete r.snapshot.derived.timing.basis[f];
    assert.throws(() => validateRecord(r), new RegExp(f), `basis without ${f} must fail`);
  }
});

// probeLifecycle still classifies by the OLD shape (no prior there) and picks that shape's status fetcher. Safe only
// because a proven board's legs share one question template (dates masked, money exact), so its old shape is never
// 'unsupported' (which would fall to the survival fetcher and throw). This guard pins that premise.
test('a MIXED $/non-$ board never proves: it stays unsupported (422), so the old-shape probe stays safe', async () => {
  const e = clone(FX.by_ladder); // DERIVED: two legs $-worded, three not
  for (const m of e.markets.slice(0, 2)) m.question = m.question.replace('Will Catena launch a token by', 'Will Catena hit $1b by');
  assert.deepEqual(marketShapeFromEvent(e, null, NOW), { shape: 'unsupported' });
  await assert.rejects(() => withNet(e, () => computeMarketRecord({ id: 'mixed', prior: null })), (err) => err.code === 422);
});

// ── final review F3: a rolling ladder whose proven batch has fully closed is re-proved ───────

/** DERIVED from by_ladder: every original leg closed; new live legs (ids, dates) added, created at the given ISO times. */
function rolledLadder(specs) {
  const e = clone(FX.by_ladder);
  e.slug = 'catena-token';
  const src = e.markets.find((m) => m.id === '2690125');
  for (const m of e.markets) { m.closed = true; m.acceptingOrders = false; }
  for (const [id, dateText, endDate, created] of specs) {
    const m = clone(src);
    m.id = id; m.question = m.question.replace(/by [A-Z][a-z]+ \d{1,2}, \d{4}/, `by ${dateText}`); m.endDate = endDate;
    m.createdAt = created; m.startDate = created; m.closed = false; m.acceptingOrders = true; m.active = true;
    m.clobTokenIds = JSON.stringify([`${id}-yes`, `${id}-no`]);
    e.markets.push(m);
  }
  return e;
}

test('F3: stored proof with no live curve leg + a fresh provable batch of >= 2 live legs → fresh proof adopted, logged once', async () => {
  const prior = proveLadder(FX.by_ladder, NOW);
  const e = rolledLadder([['901', 'March 31, 2028', '2028-04-01T03:59:00Z', '2027-12-01T10:00:00Z'],
    ['902', 'June 30, 2028', '2028-07-01T03:59:00Z', '2027-12-01T10:02:00Z']]);
  const { out, lines } = await capture('warn', () => marketShapeFromEvent(e, prior, NOW));
  assert.equal(out.shape, 'deadline_cdf');
  assert.deepEqual(out.proof.curve_legs.map((c) => c.id), ['901', '902']); // closed old batch drops out
  assert.equal(out.proof.proven_at, new Date(NOW).toISOString());
  assert.equal(lines.filter((l) => l.startsWith('[timing-proof] re-proved')).length, 1);
  assert.match(lines.find((l) => l.startsWith('[timing-proof] re-proved')), /catena-token/);
});

test('F3: stored proof with no live curve leg + a fresh batch that does NOT prove → stored proof kept, new legs created_apart', async () => {
  const prior = proveLadder(FX.by_ladder, NOW);
  const e = rolledLadder([['901', 'March 31, 2028', '2028-04-01T03:59:00Z', '2027-12-01T10:00:00Z'],
    ['902', 'June 30, 2028', '2028-07-01T03:59:00Z', '2027-12-09T10:00:00Z']]); // created 8 days apart: no proof
  const { out, lines } = await capture('warn', () => marketShapeFromEvent(e, prior, NOW));
  assert.equal(out.shape, 'deadline_cdf');
  assert.deepEqual(out.proof.curve_legs, prior.curve_legs);
  assert.deepEqual(out.proof.not_comparable, [{ id: '901', reason: 'created_apart' }, { id: '902', reason: 'created_apart' }]);
  assert.equal(lines.filter((l) => l.startsWith('[timing-proof] re-proved')).length, 0);
});

test('F3: a stored proof that still has a live curve leg is never re-proved afresh', async () => {
  const prior = proveLadder(FX.by_ladder, NOW);
  const { out, lines } = await capture('warn', () => marketShapeFromEvent(FX.by_ladder, prior, NOW + 1000));
  assert.deepEqual(out.proof, prior);
  assert.equal(lines.length, 0);
});

// ── final review F7: an end_date_mismatch exclusion is logged loudly ─────────────────────────

test('F7: proving a board with an end_date_mismatch leg warns once per excluded leg, naming it', async () => {
  const e = clone(FX.window_mismatch);
  e.slug = 'haiku-board';
  const { out, lines } = await capture('warn', () => marketShapeFromEvent(e, null, NOW));
  assert.equal(out.shape, 'deadline_cdf');
  const w = lines.filter((l) => l.startsWith('[timing-leg] end_date_mismatch'));
  assert.equal(w.length, 1);
  const payload = JSON.parse(w[0].slice('[timing-leg] end_date_mismatch '.length));
  const m = e.markets.find((x) => x.id === '5443474');
  assert.deepEqual(payload, { slug: 'haiku-board', marketId: '5443474', question: m.question, endDate: m.endDate });
});

test('F7: re-proving warns once per excluded end_date_mismatch leg too', async () => {
  const e = clone(FX.window_mismatch);
  e.slug = 'haiku-board';
  const prior = proveLadder(e, NOW);
  const { out, lines } = await capture('warn', () => marketShapeFromEvent(e, prior, NOW));
  assert.equal(out.shape, 'deadline_cdf');
  const w = lines.filter((l) => l.startsWith('[timing-leg] end_date_mismatch'));
  assert.equal(w.length, 1);
  assert.match(w[0], /5443474/);
});

// ── final review F6: a proven curve leg with no witnessed price is shown, not dropped ────────

test('F6: a proven curve leg with no price is in the record (raw null, no adjusted, stored deadline); legs_total counts it', async () => {
  const e = clone(FX.by_ladder);
  const gone = e.markets.find((m) => m.id === '2690123');
  const goneYes = parseClobTokenIds(gone)[0];
  const yes = e.markets.map((m) => parseClobTokenIds(m)[0]);
  const mid = Object.fromEntries(yes.filter((t) => t !== goneYes).map((t, i) => [t, String(0.1 + 0.1 * i)]));
  const book = Object.fromEntries(yes.filter((t) => t !== goneYes).map((t, i) => [t, { BUY: String(0.09 + 0.1 * i), SELL: String(0.11 + 0.1 * i) }]));
  const { record } = await withNet(e, () => computeMarketRecord({ id: 'catena', prior: null }), { mid, book });
  validateRecord(record);
  const d = record.snapshot.derived;
  assert.deepEqual(d.legs.map((l) => l.id), CURVE);
  const leg = d.legs.find((l) => l.id === '2690123');
  const stored = d.timing.basis.curve_legs.find((c) => c.id === '2690123');
  assert.equal(leg.raw_probability, null);
  assert.equal('adjusted_probability' in leg, false);
  assert.equal(leg.deadline, stored.deadline);
  assert.equal(leg.label, (gone.groupItemTitle && String(gone.groupItemTitle).trim()) || gone.question);
  assert.equal(d.timing.basis.legs_total, 4);
  assert.equal(d.timing.basis.legs_priced, 3);
  assert.equal(record.snapshot.raw_inputs.some((r) => r.token_id === goneYes), false); // D2: no fabricated input
});
