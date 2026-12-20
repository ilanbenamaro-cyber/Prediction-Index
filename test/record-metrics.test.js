// test/record-metrics.test.js — PR 4.5 record metrics (audit DQ P1-7 b/c, PR P1-3; D31/D35 no dollar totals).
// Wilson + t-interval maths against hand-computed fixtures, the small-n wording, bins vs the mean ask paid, and a
// render of the real /track-record page (scripts/dev/tsx-hooks.mjs; the cached reader swapped for a fixture) that
// asserts no summed dollar figure reaches the HTML.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';
import { wilson, meanCI, t975, alphaPerShare, verdict, MIN_N_TO_CALL, Z95, buildTrackRecord, trackRecordPage } from '../lib/record-format.mjs';
import { fmtUsd2 } from '../lib/edge-format.mjs';

const close = (a, b, eps = 1e-5, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const hex = (n) => String(n).padStart(16, '0');

// ---- Wilson -----------------------------------------------------------------------------------------------------
test('wilson: 16/36 matches the hand computation', () => {
  // p = 16/36 = 0.444444; z = 1.959964, z² = 3.841459, z²/n = 0.106707, denom = 1 + z²/n = 1.106707
  // center = (p + z²/(2n)) / denom = (0.444444 + 0.053354) / 1.106707 = 0.449801
  // half   = z·sqrt(p(1−p)/n + z²/(4n²)) / denom = 1.959964·sqrt(0.0068587 + 0.000741) / 1.106707 = 0.154388
  // => [0.295413, 0.604189]
  const w = wilson(16, 36);
  assert.equal(w.k, 16);
  assert.equal(w.n, 36);
  close(w.rate, 0.444444);
  close(w.lo, 0.295413);
  close(w.hi, 0.604189);
});

test('wilson: edges at 0/n and n/n stay inside [0, 1] and are not degenerate; n = 0 is null', () => {
  // 10/10: center = (1 + 0.192073)/1.384146 = 0.861234, half = 1.959964·sqrt(0 + 0.009604)/1.384146 = 0.138766
  // => [0.722467, 1]
  const all = wilson(10, 10);
  close(all.lo, 0.722467);
  assert.equal(all.hi, 1);
  const none = wilson(0, 10);
  assert.equal(none.lo, 0);
  close(none.hi, 1 - 0.722467);
  assert.equal(wilson(0, 0), null);
  assert.equal(wilson(3, 2), null);
  close(Z95, 1.959964, 1e-6);
});

// ---- t-interval -------------------------------------------------------------------------------------------------
test('t975: table values and the Cornish–Fisher tail', () => {
  close(t975(1), 12.706205);
  close(t975(3), 3.182446);
  close(t975(30), 2.042272);
  close(t975(35), 2.030108); // numerical inversion of the t CDF: 2.030107928
  close(t975(100), 1.983972); // 1.983971519
  assert.ok(Number.isNaN(t975(0)));
});

test('meanCI: four per-share alphas match the hand computation', () => {
  // alphas 0.39, −0.41, 0.28, −0.31 (see the calibration fixture below)
  // mean = −0.05/4 = −0.0125
  // squared deviations 0.16200625 + 0.15800625 + 0.08555625 + 0.08850625 = 0.494075; s² = 0.494075/3 = 0.16469167
  // s = 0.405822, se = s/√4 = 0.202911, t(0.975, 3) = 3.182446, half = 0.645757
  // => [−0.658257, 0.633257]
  const m = meanCI([0.39, -0.41, 0.28, -0.31]);
  assert.equal(m.n, 4);
  close(m.mean, -0.0125);
  close(m.sd, 0.405822);
  close(m.lo, -0.658257);
  close(m.hi, 0.633257);
  assert.deepEqual(meanCI([0.2]), { n: 1, mean: 0.2, sd: null, lo: null, hi: null });
  assert.equal(meanCI([]), null);
});

test('alphaPerShare = (paid − cost − fees)/shares = outcome − price paid − fee per share; null when unknown', () => {
  close(alphaPerShare({ shares: '100', paid: '100', cost: '60', fees: '1' }), 0.39);
  close(alphaPerShare({ shares: 50, paid: 0, cost: 20, fees: 0.5 }), -0.41);
  assert.equal(alphaPerShare({ shares: 100, paid: null, cost: 60, fees: 1 }), null);
  assert.equal(alphaPerShare({ shares: 0, paid: 0, cost: 0, fees: 0 }), null);
});

// ---- small-n wording --------------------------------------------------------------------------------------------
test('verdict: "Too early to call (n = …)" below MIN_N_TO_CALL or when the CI spans 0', () => {
  assert.equal(MIN_N_TO_CALL, 30);
  const ahead = { n: 0, mean: 0.05, sd: 0.01, lo: 0.04, hi: 0.06 };
  assert.equal(verdict(ahead, 29).text, 'Too early to call (n = 29)'); // small n, even with a CI above 0
  assert.deepEqual(verdict(ahead, 30), { call: 'ahead', text: 'Ahead of the price paid (n = 30)' });
  assert.deepEqual(verdict({ ...ahead, lo: -0.06, hi: -0.04 }, 40), { call: 'behind', text: 'Behind the price paid (n = 40)' });
  assert.deepEqual(verdict({ ...ahead, lo: -0.14, hi: 0.18 }, 36), { call: 'too_early', text: 'Too early to call (n = 36)' });
  assert.equal(verdict({ ...ahead, lo: 0, hi: 0.1 }, 36).call, 'too_early'); // touching 0 is spanning it
  assert.equal(verdict(null, 36).call, 'too_early');
  assert.equal(verdict(null, 0), null);
});

// ---- the model ----------------------------------------------------------------------------------------------------
const calPayload = (i, o = {}) => ({
  kind: 'calibration',
  id: hex(i),
  marketId: `mc${i}`,
  question: `Will ${i} happen?`,
  side: 'YES',
  token: 't',
  bin: { n: 1840, rate: 0.62, lo: 0.6, hi: 0.64 },
  binKey: 'sports|over|H1',
  binsVersion: 'bv1',
  shares: 100,
  perShareCost: 0.5,
  perShareFee: 0.01,
  tradable: true,
  ...o,
});
let nextId = 1;
const calRow = (i, won, cost, fees, o = {}) => ({
  id: nextId++,
  kind: 'calibration',
  signal_id: hex(i),
  basis: 'qualified',
  event_seq: 1,
  status: 'scored',
  reason: null,
  legs: [{ marketId: `mc${i}`, side: o.side ?? 'YES', won, closedTime: '2026-12-10 10:00:00+00' }],
  resolution_sha256: 'ab'.repeat(32),
  shares: '100',
  cost: String(cost),
  fees: String(fees),
  paid: won ? '100' : '0',
  pnl: String((won ? 100 : 0) - cost - fees),
  ret: String(((won ? 100 : 0) - cost - fees) / (cost + fees)),
  promised_met: null,
  won,
  scored_at: '2026-12-11T10:00:00Z',
  supersedes: null,
  ...o,
});
const calLog = (i, o) => ({ kind: 'calibration', signalId: hex(i), events: [{ seq: 1, kind: 'opened', payload: calPayload(i, o) }], anchorSeq: null });

test('cards: hit rate (Wilson), alpha (t-interval) and the verdict from the 4-row hand fixture', () => {
  nextId = 1;
  // won/cost/fees per 100 shares -> alpha 0.39, −0.41, 0.28, −0.31 (the meanCI fixture above)
  const spec = [
    [1, true, 60, 1],
    [2, false, 40, 1],
    [3, true, 70, 2],
    [4, false, 30, 1],
  ];
  const v = buildTrackRecord({ scores: spec.map(([i, w, c, f]) => calRow(i, w, c, f)), logs: spec.map(([i]) => calLog(i)) });
  const s = v.statistical;
  assert.deepEqual(s.promisedMetOrWon, [2, 4]);
  // wilson(2, 4): p = 0.5, z²/n = 0.960365, denom 1.960365, center = (0.5 + 0.480182)/1.960365 = 0.5,
  // half = 1.959964·sqrt(0.0625 + 0.060023)/1.960365 = 0.349962 => [0.150038, 0.849962]
  close(s.hitRate.lo, 0.150038, 2e-6);
  close(s.hitRate.hi, 0.849962, 2e-6);
  close(s.alpha.mean, -0.0125);
  close(s.alpha.lo, -0.658257);
  close(s.alpha.hi, 0.633257);
  assert.equal(s.verdict.text, 'Too early to call (n = 4)');
  assert.equal(v.guaranteed.hitRate, null);
  assert.equal(v.guaranteed.alpha, null);
  assert.equal(v.guaranteed.verdict, null);
});

test('bins: observed YES rate with a Wilson interval vs the MEAN ASK PAID (implied YES), not the bin rate', () => {
  nextId = 1;
  const scores = [
    calRow(1, true, 60, 1),
    calRow(2, false, 40, 1),
    calRow(3, true, 70, 2), // YES asks 0.60, 0.40, 0.70
    calRow(4, true, 30, 1, { side: 'NO' }), // NO won at ask 0.30 => implied YES 0.70, YES did not happen
  ];
  const logs = [calLog(1), calLog(2), calLog(3), calLog(4, { side: 'NO', binKey: 'sports|under|H1', bin: { rate: 0.2, lo: 0.18, hi: 0.22 } })];
  const v = buildTrackRecord({ scores, logs });
  const over = v.binsHeld.find((b) => b.binKey === 'sports|over|H1');
  const under = v.binsHeld.find((b) => b.binKey === 'sports|under|H1');
  // over: 2 of 3 YES; mean ask (0.60 + 0.40 + 0.70)/3 = 0.566667; the bin's predicted 0.62 is NOT the comparison
  assert.equal(over.observed.k, 2);
  assert.equal(over.observed.n, 3);
  close(over.meanAsk, 0.566667);
  const w = wilson(2, 3);
  assert.equal(over.observed.lo, w.lo);
  assert.equal(over.observed.hi, w.hi);
  assert.equal(over.predicted.rate, 0.62);
  close(under.meanAsk, 0.7); // 1 − NO ask 0.30
  assert.equal(under.observed.k, 0);
});

// ---- render: no summed dollar figure in the page ------------------------------------------------------------------
const PAGE_GLOBAL = '__TRACK_RECORD_PAGE_FIXTURE__';
register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const fakeReader = `data:text/javascript,${encodeURIComponent(`export async function readTrackRecordPage() { return globalThis.${PAGE_GLOBAL}; }`)}`;
// the page asks who is reading (plan 6.1: members get the full view); here, always a member
const fakeSession = `data:text/javascript,${encodeURIComponent(`export async function getSessionUser() { return { id: 'member', email: '' }; }`)}`;
register(
  `data:text/javascript,${encodeURIComponent(`
  export async function resolve(s, c, next) {
    if (s === '@/lib/record-read.mjs') return { url: ${JSON.stringify(fakeReader)}, shortCircuit: true };
    if (s === '@/lib/auth/session') return { url: ${JSON.stringify(fakeSession)}, shortCircuit: true };
    return next(s, c);
  }`)}`,
);
const { default: TrackRecordPage } = await import('../app/(record)/track-record/page.tsx');

function recordWorld() {
  nextId = 1;
  const scores = [];
  const logs = [];
  // 36 calibration signals, 16 won (prod's shape on 2026-12-18), varied asks so no sum collides with a row value
  for (let i = 1; i <= 36; i++) {
    const won = i <= 16;
    const cost = 31 + ((i * 7) % 37) + i / 100;
    scores.push(calRow(i, won, cost, 0.5 + (i % 3) / 10));
    logs.push(calLog(i));
  }
  // 3 edges, each paid what it promised
  for (const [i, cost, fees] of [
    [101, 97.13, 0.41],
    [102, 188.6, 1.07],
    [103, 45.2, 0.22],
  ]) {
    const shares = Math.round(cost);
    scores.push({
      id: nextId++,
      kind: 'edge',
      signal_id: hex(i),
      basis: 'qualified',
      event_seq: 1,
      status: 'scored',
      reason: null,
      legs: [{ marketId: `m${i}`, side: 'YES', won: true, closedTime: '2026-12-09 10:00:00+00' }],
      resolution_sha256: 'cd'.repeat(32),
      shares: String(shares),
      cost: String(cost),
      fees: String(fees),
      paid: String(shares),
      pnl: String(shares - cost - fees),
      ret: String((shares - cost - fees) / (cost + fees)),
      promised_met: true,
      won: null,
      scored_at: '2026-12-10T10:00:00Z',
      supersedes: null,
    });
    logs.push({
      kind: 'edge',
      signalId: hex(i),
      anchorSeq: null,
      events: [
        {
          seq: 1,
          kind: 'opened',
          payload: {
            id: hex(i),
            family: 'threshold',
            eventTitle: `Event ${i}`,
            legs: [{ marketId: `m${i}`, side: 'YES', question: 'q?' }],
            shares,
            perShareCost: cost / shares,
            gross: 1,
            net: 0.9,
            payout: 1,
            tradable: true,
          },
        },
      ],
    });
  }
  return { scores, logs };
}

test('render: the real /track-record page shows the metrics and no summed dollar figure', async () => {
  const { scores, logs } = recordWorld();
  const v = buildTrackRecord({ scores, logs });
  globalThis[PAGE_GLOBAL] = trackRecordPage(v, 1, 1, { asOf: '2026-12-18T12:00:00Z', source: 'display' });
  const html = renderToStaticMarkup(await TrackRecordPage({ searchParams: Promise.resolve({}) }));

  assert.match(html, /data-field="verdict-statistical" data-call="too_early"><b>Too early to call \(n = 36\)<\/b>/);
  assert.match(html, /Won 44% \(95% Wilson interval 30%–60%\)/);
  assert.match(html, /Paid ≥ promised 100% \(95% Wilson interval 44%–100%\)/);
  assert.match(html, /data-field="alpha-statistical">Alpha per share [−+]?\d+\.\d pp \(95% CI [−+]?\d+\.\d pp to [−+]?\d+\.\d pp\)/);
  // the bins' dot plot is drawn at the mean ask paid, with explicit precision (fmtRate), never "<1%"
  const bins = html.slice(html.indexOf('data-field="bins-held"'));
  assert.match(bins, /<th scope="col">Priced<\/th>/);
  assert.match(bins, /<td>\d+\.\d{1,2}%<\/td>/);

  // the two panels (before the rows table) carry no dollar figure at all
  const summary = html.slice(html.indexOf('data-field="card-guaranteed"'), html.indexOf('data-field="record-rows-section"'));
  assert.ok(summary.length > 500, 'summary slice found');
  assert.doesNotMatch(summary, /\$/);

  // every $ figure on the page is a per-row value (or the "≥ $1" rule in the lead copy), never a sum
  const rows = v.scored;
  const allowed = new Set(['$1']);
  for (const r of rows) {
    for (const x of [r.cost, r.paid, r.pnl]) if (x != null) allowed.add(fmtUsd2(Math.abs(x)).replace(/^-/, ''));
  }
  const figures = html.match(/\$[\d,]+(?:\.\d+)?/g) ?? [];
  assert.ok(figures.length >= rows.length * 3, 'the per-row dollar cells rendered');
  for (const f of figures) assert.ok(allowed.has(f), `dollar figure ${f} is not a per-row value`);
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  for (const kind of ['edge', 'calibration', null]) {
    const mine = rows.filter((r) => kind == null || r.kind === kind);
    for (const field of ['cost', 'paid', 'pnl', 'fees']) {
      const total = fmtUsd2(Math.abs(sum(mine.map((r) => r[field] ?? 0)))).replace(/^-/, '');
      if (allowed.has(total)) continue; // coincides with a row value (not expected with this fixture)
      assert.ok(!html.includes(total), `summed ${kind ?? 'all'} ${field} ${total} appears in the page`);
    }
  }
  delete globalThis[PAGE_GLOBAL];
});
