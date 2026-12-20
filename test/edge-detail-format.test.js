// test/edge-detail-format.test.js — pure helpers behind the edge detail page (lib/edge-format.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mathsLine, fmtUsd2, fmtShares, levelRows, fmtUtc, historyRows, RESOLUTION_RISK_NOTE, legTitle, tamperCanonical, statusLabel, fillLine, edgeStatus } from '../lib/edge-format.mjs';

const edge = (o = {}) => ({
  id: 'a'.repeat(16), family: 'deadline', eventId: 'e1',
  legs: [
    { marketId: 'm1', token: 't1', side: 'YES', question: 'Will X happen by June 30?' },
    { marketId: 'm2', token: 't2', side: 'NO', question: 'Will X happen by March 31?' },
  ],
  payout: 1, maxLevels: 2, shares: 100, perShareCost: 0.9, gross: 10, net: 8, netPerShare: 0.08,
  annualized: 0.5, daysToResolution: 30, tradable: true, reason: null,
  booksSha256: 'b'.repeat(64), booksUsed: [[{ price: 0.5, size: 60 }, { price: 0.52, size: 40 }], [{ price: 0.4, size: 100 }]],
  computedAt: '2026-12-01T11:59:30Z', ...o,
});

test('mathsLine: payout − cost − fees = net, per share and total', () => {
  const m = mathsLine(edge());
  assert.deepEqual(m.perShare, { payout: 1, cost: 0.9, fees: 0.02, net: 0.08 });
  assert.deepEqual(m.total, { payout: 100, cost: 90, fees: 2, net: 8 });
  assert.equal(m.text.perShare, '$1.0000 − $0.9000 − $0.0200 = $0.0800');
  assert.equal(m.text.total, '$100.00 − $90.00 − $2.00 = $8.00');
});

test('mathsLine: exclusive payout n-1; float dust in fees clamps to 0; negative net shown with sign', () => {
  const m = mathsLine(edge({ payout: 2, perShareCost: 1.5, netPerShare: 0.5, net: 50 }));
  assert.equal(m.perShare.fees, 0);
  const n = mathsLine(edge({ netPerShare: -0.01, net: -1, perShareCost: 0.98 }));
  assert.equal(n.perShare.fees, 0.03);
  assert.match(n.text.perShare, /= −\$0\.0100$/);
});

test('fmtUsd2 / fmtShares', () => {
  assert.equal(fmtUsd2(1234.5), '$1,234.50');
  assert.equal(fmtUsd2(-3), '−$3.00');
  assert.equal(fmtShares(100), '100');
  assert.equal(fmtShares(12.3456), '12.35');
  assert.equal(fmtShares(144016.26), '144,016'); // VX P2-6: separators, whole shares from 1,000
});

test('levelRows: price and full size only (no walked cost columns)', () => {
  assert.deepEqual(levelRows([{ price: 0.5, size: 60 }, { price: 0.52, size: 40 }]),
    [{ price: 0.5, size: 60 }, { price: 0.52, size: 40 }]);
});

test('mathsLine: fee_unknown never shows a $0 fee', () => {
  const m = mathsLine(edge({ reason: 'fee_unknown', tradable: false }));
  assert.equal(m.perShare.fees, null);
  assert.equal(m.total.fees, null);
  assert.equal(m.feesUnknown, true);
  assert.equal(m.netLabel, 'net before fees (fees unknown)');
  assert.equal(m.text.perShare, '$1.0000 − $0.9000 − fees unknown (not included) = $0.0800');
  assert.equal(m.text.total, '$100.00 − $90.00 − fees unknown (not included) = $8.00');
  assert.equal(mathsLine(edge()).netLabel, 'net');
});

test('statusLabel: any reason rendered generically', () => {
  assert.equal(statusLabel(edge()), 'tradable');
  assert.equal(statusLabel(edge({ tradable: false, reason: 'past_end_date' })), 'untradable: past_end_date');
  assert.equal(statusLabel(edge({ tradable: false, reason: 'brand_new_reason' })), 'untradable: brand_new_reason');
  assert.equal(statusLabel(edge({ tradable: false, reason: null })), 'untradable');
});

test('fillLine uses stored shares and perShareCost', () => {
  assert.equal(fillLine(edge()), 'The trade fills 100 shares across these levels; per-share cost $0.9000');
});

test('legTitle: side + question', () => {
  assert.equal(legTitle(edge().legs[1]), 'NO · Will X happen by March 31?');
});

test('fmtUtc: ISO → "Dec 1, 11:59 UTC"; bad input → dash', () => {
  assert.equal(fmtUtc('2026-12-01T11:59:30.123Z'), 'Dec 1, 11:59 UTC'); // the lib/fmt.mjs standard (PR 3.2)
  assert.equal(fmtUtc('nope'), '—');
  assert.equal(fmtUtc(null), '—');
});

test('historyRows: newest first, with net/sh and size from the event edge', () => {
  const rows = historyRows([
    { seq: 1, kind: 'opened', at: '2026-12-01T10:00:00Z', edge: edge() },
    { seq: 2, kind: 'closed', at: '2026-12-01T11:00:00Z', edge: edge({ netPerShare: 0.05, shares: 50 }) },
  ]);
  assert.deepEqual(rows.map((r) => r.seq), [2, 1]);
  assert.equal(rows[0].kind, 'closed');
  assert.equal(rows[0].netPerShare, 0.05);
  assert.equal(rows[0].sizeUsd, 45);
  assert.equal(rows[0].feesUnknown, false);
  assert.equal(historyRows([{ seq: 3, kind: 'opened', at: '2026-12-01T10:00:00Z', edge: edge({ reason: 'fee_unknown' }) }])[0].feesUnknown, true);
  assert.equal(rows[1].at, 'Dec 1, 10:00 UTC');
});

test('historySpells: minute flicker collapses into spells; long gaps split; still-open spell has no end', async () => {
  const { historySpells } = await import('../lib/edge-format.mjs');
  const at = (hm) => `2026-12-04T${hm}:00Z`;
  let seq = 0;
  const ev = (kind, hm, o = {}) => ({ seq: ++seq, kind, at: at(hm), edge: edge(o) });
  const spells = historySpells([
    ev('opened', '03:00', { netPerShare: 0.003, shares: 10 }), ev('closed', '03:01'),
    ev('opened', '03:03', { netPerShare: 0.005 }), ev('resized', '03:05', { shares: 200 }), ev('closed', '03:06'), // 2 min gap: merges
    ev('opened', '05:27'), ev('resized', '05:30'), ev('closed', '05:40'),                                         // 141 min gap: new spell
    ev('opened', '23:11'),                                                                                         // still open
  ]);
  assert.equal(spells.length, 3);
  assert.equal(spells[0].open, true); assert.equal(spells[0].to, null); assert.equal(spells[0].from, 'Dec 4, 23:11 UTC');
  assert.deepEqual([spells[1].from, spells[1].to, spells[1].minutes, spells[1].resizes, spells[1].reopens], ['Dec 4, 05:27 UTC', 'Dec 4, 05:40 UTC', 13, 1, 0]);
  const s = spells[2];
  assert.deepEqual([s.from, s.to, s.reopens, s.resizes, s.events], ['Dec 4, 03:00 UTC', 'Dec 4, 03:06 UTC', 1, 1, 5]);
  assert.equal(s.netMin, 0.003); assert.equal(s.netMax, 0.08); // fixture default netPerShare 0.08
  assert.equal(s.sizeMin, 9); assert.equal(s.sizeMax, 180);
  // a window that starts mid-spell (no opened in view) is flagged, never invented
  const t = historySpells([{ seq: 7, kind: 'resized', at: at('10:00'), edge: edge() }, { seq: 8, kind: 'closed', at: at('10:05'), edge: edge() }]);
  assert.equal(t.length, 1); assert.equal(t[0].truncated, true);
  assert.deepEqual(historySpells([]), []);
  const { fmtMinutes } = await import('../lib/edge-format.mjs');
  assert.equal(fmtMinutes(13), '13 min'); assert.equal(fmtMinutes(310), '5h 10m'); assert.equal(fmtMinutes(7250), '5d 0h'); assert.equal(fmtMinutes(null), '—');
});

test('resolution-risk note names UMA disputes, ambiguous wording, same-rules guard', () => {
  assert.match(RESOLUTION_RISK_NOTE, /UMA/);
  assert.match(RESOLUTION_RISK_NOTE, /ambiguous/i);
  assert.match(RESOLUTION_RISK_NOTE, /same-rules/i);
});

test('tamperCanonical changes exactly the first size digit', () => {
  const c = '[[{"price":0.5,"size":60},{"price":0.52,"size":40}]]';
  const t = tamperCanonical(c);
  assert.notEqual(t, c);
  assert.equal(t, '[[{"price":0.5,"size":70},{"price":0.52,"size":40}]]');
});

test('edgeStatus: closed is neutral "closed (no longer current)", stale is neutral, never green', () => {
  const NOWMS = Date.parse('2026-12-01T12:00:00Z');
  assert.deepEqual(edgeStatus(edge(), { current: true, nowMs: NOWMS }), { text: 'tradable', tone: 'up' });
  assert.deepEqual(edgeStatus(edge(), { current: false, nowMs: NOWMS }), { text: 'closed (no longer current)', tone: 'neutral' });
  assert.deepEqual(edgeStatus(edge({ computedAt: '2026-12-01T11:50:00Z' }), { current: true, nowMs: NOWMS }),
    { text: 'stale — not tradable now', tone: 'neutral' });
  assert.deepEqual(edgeStatus(edge({ tradable: false, reason: 'below_min_order' }), { current: true, nowMs: NOWMS }),
    { text: 'untradable: below_min_order', tone: 'warn' });
});
