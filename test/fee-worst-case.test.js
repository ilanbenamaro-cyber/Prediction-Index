// test/fee-worst-case.test.js — PR 4.2 (owner item O4, DQ P1-1, PR P1-8; owner ruling: top-up sizing). Every edge and
// calibration signal is priced under both fee models (fee in USDC; fee taken in shares) with each bought leg topped up
// by 1/(1 − rate·(1−p)) so it delivers the basket size under either; the worse net decides. Hand calculations in the
// comments; derivation in notes/2026-12-fee-model-active.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feeFnFromSchedule, shareFeeFnFromSchedule, feeModelsFromSchedule, FEE_MODEL } from '../lib/ingest/fees.mjs';
import { sumTopK } from '../core/edges/fee-models.js';
import { walkBasket, walkBasketTopUp } from '../core/edges/book.js';
import { detectEdges } from '../core/edges/detect.js';
import { validateEdge, EDGE_SCHEMA_VERSION } from '../core/edges/validate.js';
import { checkEdge, isWorstOfTwo } from '../lib/verify-edges-checks.mjs';
import { checkSignal } from '../lib/verify-calibration-checks.mjs';
import { detectCalibration, walkSide } from '../core/calibration/signal.js';
import { validateSignal } from '../core/calibration/validate.js';
import { ratingConfigOf } from '../core/calibration/category.js';
import { feeModelLine, buyLines, fmtBuyShares, mathsLine, REBATES_NOTE } from '../lib/edge-format.mjs';

// these calibration fixtures are v1 bins (12 bands; band 10 = 90–95%): rate them with a v1 bins row's config
const V1 = ratingConfigOf(null);

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);
const INFO5 = { feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true, rebateRate: 0.25 } };
const fee5 = feeFnFromSchedule(INFO5);
const NOW = Date.parse('2026-12-01T00:00:00Z');
const END = '2027-03-31T00:00:00Z';

test('fees.mjs exposes both models; hand calc at rate 0.05, p = 0.098', () => {
  const m = feeModelsFromSchedule(INFO5);
  near(m.usdc(0.098), 0.05 * 0.098 * 0.902, 1e-12); // 0.0044198 USDC per share
  near(m.shares(0.098), 0.05 * 0.902, 1e-12); //        0.0451 shares lost per share bought → pays out 0.9549
  near(shareFeeFnFromSchedule(INFO5)(0.87), 0.0065, 1e-12);
  assert.equal(FEE_MODEL, 'worst_of_two_topup');
  for (const bad of [null, {}, { feesEnabled: true }, { feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 2, takerOnly: true } }]) {
    assert.equal(feeModelsFromSchedule(bad), null);
    assert.equal(shareFeeFnFromSchedule(bad), null);
  }
  const off = feeModelsFromSchedule({ feesEnabled: false });
  assert.equal(off.usdc(0.4), 0);
  assert.equal(off.shares(0.4), 0);
  assert.equal(sumTopK([1, 5, 3], 2), 8);
});

// ── fixture: rate 0.05, NO at 9.8¢ ──
const leg = (n) => ({ marketId: `m${n}`, question: `FDV above ${n}?`, key: n, yesToken: `y${n}`, noToken: `n${n}`, endDate: END });
const threshold = { family: 'threshold', direction: 'above', eventId: 'e', legs: [leg(1), leg(2)] }; // YES low + NO high
const books2 = (yes, no) =>
  new Map([
    ['y1', { asks: yes.map(([p, s]) => ({ price: String(p), size: String(s) })) }],
    ['n2', { asks: no.map(([p, s]) => ({ price: String(p), size: String(s) })) }],
  ]);
const detect = (books, s = threshold) => detectEdges(s, books, { feeFnOf: () => fee5, now: NOW });

test('top-up hand calc: YES 87¢ + NO 9.8¢ stays tradable; the equal-share cross-check would have killed it', () => {
  const [e] = detect(books2([[0.87, 100]], [[0.098, 100]]));
  // share fees: YES .05·.13 = .0065 (keep .9935), NO .05·.902 = .0451 (keep .9549). Capacity in held shares: YES 99.35,
  // NO 95.49 → hold q = 95.49; buy YES 95.49/.9935 = 96.114746, NO 100.
  // cost = 96.114746·.87 + 9.8 = 93.419829; gross (= share-model net) = 95.49 − 93.419829 = 2.070171
  // USDC fee on the topped-up order = 96.114746·.005655 + 100·.0044198 = .985509 → USDC-model net 1.084662 (the worse)
  assert.equal(e.shares, 95.49);
  assert.deepEqual(e.legShares, [96.114746, 100]);
  near(e.netShareFee, 2.070171);
  near(e.netUsdcFee, 1.084662);
  near(e.net, 1.084662);
  assert.equal(e.tradable, true);
  assert.equal(e.feeModel, 'worst_of_two_topup');
  // equal shares (100 each): under (b) the NO alone pays 95.49 → 3.2 − 4.51 = −1.31 (internal cross-check only)
  near(walkBasket([[{ price: 0.87, size: 100 }], [{ price: 0.098, size: 100 }]], 1, [fee5, fee5], 10, { worstOfTwo: true }).net, -1.31);
  assert.deepEqual(validateEdge(e), { ok: true });
});

test('fixture: NO at 9.8¢ flips to untradable when even the topped-up order loses (old rule called it tradable)', () => {
  const books = books2([[0.888, 200]], [[0.098, 100]]);
  const [e] = detect(books);
  // YES keep 1 − .05·.112 = .9944, NO keep .9549 → hold 95.49; buy YES 95.49/.9944 = 96.027755, NO 100
  // cost = 96.027755·.888 + 9.8 = 95.072647 → share-model net 95.49 − 95.072647 = .417353
  // USDC fee = 96.027755·(.05·.888·.112 = .0049728) + .44198 = .919507 → USDC-model net −.502154
  near(e.netShareFee, 0.417353);
  near(e.netUsdcFee, -0.502154);
  near(e.net, -0.502154);
  assert.equal(e.tradable, false);
  assert.equal(e.reason, 'net_not_positive');
  // pre-4.2 rule, 100 each: gross 1.4 − fees .93926 = +.46074 → was tradable
  near(walkBasket([[{ price: 0.888, size: 200 }], [{ price: 0.098, size: 100 }]], 1, [fee5, fee5]).net, 0.46074);
});

test('top-up walk across two levels: the top-up spills, f_s is per level, the walk stops at book depth', () => {
  const ls = [
    [
      { price: 0.5, size: 100 },
      { price: 0.52, size: 100 },
    ],
    [{ price: 0.4, size: 300 }],
  ];
  const w = walkBasketTopUp(ls, 1, [fee5, fee5]);
  // YES L1 keep .975 (cap 97.5), YES L2 keep .976 (cap 97.6), NO keep .97 (cap 291)
  // step 1: hold 97.5 → buy YES 100 @.50, NO 97.5/.97 = 100.515464 @.40
  // step 2: (.52 + .01248)/.976 + (.4 + .012)/.97 = .970316 < 1 → hold 97.6 more → YES 100 @.52, NO 100.618557; YES exhausted
  // held 195.1; buy YES 200, NO 201.134021; cost 50 + 52 + 80.453608 = 182.453608; gross 12.646392
  // USDC fees 1.25 + 1.248 + 201.134021·.012 = 4.911608 → 7.734784
  assert.equal(w.shares, 195.1);
  assert.deepEqual(w.legShares, [200, 201.134021]);
  near(w.cost, 182.453608);
  near(w.netShareFee, 12.646392);
  near(w.netUsdcFee, 7.734784);
  near(w.net, 7.734784);
  assert.deepEqual(
    w.levelsUsed[1].map((l) => Math.round(l.size * 1e6) / 1e6),
    [100.515464, 100.618557],
  );
  assert.equal(w.booksTouched[0].length, 2);
  // zero fees: the top-up walk is the pre-4.2 walk
  const z = walkBasketTopUp(ls, 1, [() => 0, () => 0]),
    o = walkBasket(ls, 1, [() => 0, () => 0]);
  for (const k of ['shares', 'cost', 'gross', 'net', 'perShareCost']) assert.equal(z[k], o[k], k);
});

test('exclusive basket (payout 2): each NO leg topped up to the same held count', () => {
  const ex = { family: 'exclusive', eventId: 'x', legs: [leg(1), leg(2), leg(3)] };
  const books = new Map([
    ['n1', { asks: [{ price: '0.6', size: '100' }] }],
    ['n2', { asks: [{ price: '0.62', size: '100' }] }],
    ['n3', { asks: [{ price: '0.65', size: '100' }] }],
  ]);
  const [e] = detect(books, ex);
  // keeps .98 / .981 / .9825 → hold 98; buy 100, 99.898063, 99.745547; cost 186.771405; gross 196 − 186.771405 = 9.228595
  // USDC fees 1.2 + 99.898063·.01178 + 99.745547·.011375 = 3.511405 → 5.71719
  assert.equal(e.shares, 98);
  assert.deepEqual(e.legShares, [100, 99.898063, 99.745547]);
  near(e.netShareFee, 9.228595);
  near(e.net, 5.71719);
  assert.equal(e.tradable, true);
});

test('fee_unknown keeps feeModel and legShares (= shares) but omits the per-model nets', () => {
  const [u] = detectEdges(threshold, books2([[0.87, 100]], [[0.098, 100]]), { feeFnOf: () => null, now: NOW });
  assert.equal(u.reason, 'fee_unknown');
  assert.deepEqual(u.legShares, [100, 100]);
  assert.equal('netUsdcFee' in u, false);
  assert.deepEqual(validateEdge(u), { ok: true });
});

test('edge schema 1.1.0: feeModel needs legShares; a per-model net needs feeModel and its partner; old rows validate', () => {
  assert.equal(EDGE_SCHEMA_VERSION, '1.2.0'); // 1.2.0: PR 6.4 resolutionRule + resolution flags (additive)
  const [e] = detect(books2([[0.87, 100]], [[0.098, 100]]));
  const { feeModel, netUsdcFee, netShareFee, legShares, ...old } = e;
  assert.deepEqual(validateEdge(old), { ok: true });
  assert.equal(validateEdge({ ...old, netUsdcFee }).ok, false);
  assert.equal(validateEdge({ ...old, legShares }).ok, false);
  assert.equal(validateEdge({ ...old, feeModel, netUsdcFee, netShareFee }).ok, false); // no legShares
  assert.equal(validateEdge({ ...e, feeModel: 'worst_of_two' }).ok, false);
  void netShareFee;
});

const tokenFeeFn = new Map(['y1', 'n1', 'y2', 'n2'].map((t) => [t, fee5]));

test('verify-edges replays a 4.2 edge with the top-up walk and catches tampering', () => {
  const [e] = detect(
    books2(
      [
        [0.5, 100],
        [0.52, 100],
      ],
      [[0.4, 300]],
    ),
  );
  assert.ok(isWorstOfTwo(e));
  assert.deepEqual(checkEdge(e, { tokenFeeFn, rowId: e.id, logged: e }).failures, []);
  assert.ok(checkEdge({ ...e, legShares: [200, 200] }, { tokenFeeFn }).failures.some((f) => /legShares/.test(f)));
  assert.ok(checkEdge({ ...e, netShareFee: 1 }, { tokenFeeFn }).failures.some((f) => /netShareFee/.test(f)));
  const [bad] = detect(books2([[0.888, 200]], [[0.098, 100]]));
  assert.ok(checkEdge({ ...bad, tradable: true, reason: null }, { tokenFeeFn }).failures.length > 0);
});

test('verify-edges does not fail a pre-4.2 row for predating the rule, and reports whether the new rule flips it', () => {
  const books = [[{ price: 0.888, size: 200 }], [{ price: 0.098, size: 100 }]];
  const w = walkBasket(books, 1, [fee5, fee5]);
  const [e] = detect(books2([[0.888, 200]], [[0.098, 100]]));
  const row = {
    ...e,
    shares: w.shares,
    perShareCost: w.perShareCost,
    gross: w.gross,
    net: w.net,
    netPerShare: w.net / w.shares,
    tradable: true,
    reason: null,
    booksUsed: w.booksTouched,
  };
  delete row.feeModel;
  delete row.netUsdcFee;
  delete row.netShareFee;
  delete row.legShares;
  row.booksSha256 = e.booksSha256;
  const c = checkEdge(row, { tokenFeeFn, rowId: row.id, logged: row });
  assert.deepEqual(c.failures, []);
  assert.equal(c.worstOfTwo, false);
  assert.equal(c.newRule.flips, true);
  near(c.newRule.net, -0.502154);
  // the same old row replayed under the NEW rule would (wrongly) fail: that is why the rule version is checked
  assert.ok(
    checkEdge({ ...row, feeModel: 'worst_of_two_topup', legShares: e.legShares, netUsdcFee: e.netUsdcFee, netShareFee: e.netShareFee }, { tokenFeeFn }).failures
      .length > 0,
  );
});

// ── calibration ──
const BIN = { n: 500, k: 475, rate: 0.95, lo: 0.93, hi: 0.966, meanPrice: 0.91, direction: 'over' };
const calNow = Date.parse('2026-12-01T12:00:00Z');
const calCand = {
  marketId: 'm1',
  eventId: 'e1',
  question: 'Q',
  endDate: new Date(calNow + 7 * 86_400_000).toISOString(),
  category: 'sports',
  volume: 50_000,
  outcomes: '["Yes", "No"]',
  yesToken: 'y',
  noToken: 'n',
  fee: 0,
};
const calDetect = (levels) =>
  detectCalibration(
    calCand,
    new Map([['y', { asks: levels.map(([p, s]) => ({ price: String(p), size: String(s) })) }]]),
    {
      liveBins: { 'sports|10|H2': BIN },
      binsVersion: 'bv',
      now: calNow,
      feeFnOf: () => fee5,
      feeInfoOf: () => INFO5,
    },
    V1,
  );
const binsOf = { bins: new Map([['sports|10|H2', { key: 'sports|10|H2', status: 'live', ...BIN }]]) };

test('calibration: a level is rated only while the topped-up order beats the bound', () => {
  // YES at .91: USDC fee .004095, keep .9955 → bound edge lo − .914095/.9955 = lo − .918227
  const ladder = [{ price: 0.91, size: 100 }];
  assert.ok(walkSide({ ladder, side: 'YES', band: 10, bin: { ...BIN, lo: 0.9183 }, feeFn: fee5, topUp: true, cfg: V1 }));
  const tight = { ...BIN, lo: 0.9182 }; // old rule: .9182 − .914095 > 0; top-up: −.000027
  assert.ok(walkSide({ ladder, side: 'YES', band: 10, bin: tight, feeFn: fee5, cfg: V1 }));
  assert.equal(walkSide({ ladder, side: 'YES', band: 10, bin: tight, feeFn: fee5, topUp: true, cfg: V1 }), null);
});

test('calibration signal: buyShares, both EVs, schema-valid, replays under its rule; old signals under theirs', () => {
  const [s] = calDetect([[0.9, 100]]);
  assert.equal(s.feeModel, 'worst_of_two_topup');
  assert.equal(s.buyShares, 100);
  assert.equal(s.shares, 99.5);
  near(s.evUsdcFee, 0.040955);
  near(s.evShareFee, 0.045477);
  assert.deepEqual(validateSignal(s), { ok: true });
  assert.deepEqual(checkSignal(s, { binsOfVersion: binsOf, rowId: s.id }).failures, []);
  assert.ok(checkSignal({ ...s, buyShares: 99.5 }, { binsOfVersion: binsOf }).failures.some((f) => /replay buyShares/.test(f)));
  const noBuy = { ...s };
  delete noBuy.buyShares;
  assert.equal(validateSignal(noBuy).ok, false);
  // pre-4.2 signal (USDC only, 100 held): EV .95 − .9 − .0045 = .0455, bound .0255
  const old = { ...s, shares: 100, perShareCost: 0.9, perShareFee: 0.0045, evPerShare: 0.0455, netPerShare: 0.0455, edgeAtBound: 0.0255 };
  delete old.feeModel;
  delete old.evUsdcFee;
  delete old.evShareFee;
  delete old.buyShares;
  assert.deepEqual(validateSignal(old), { ok: true });
  assert.deepEqual(checkSignal(old, { binsOfVersion: binsOf }).failures, []);
});

// ── UI text ──
test('ticket lines, fee line and rebates note; absent for old rows', () => {
  const [e] = detect(
    books2(
      [
        [0.5, 100],
        [0.52, 100],
      ],
      [[0.4, 300]],
    ),
  );
  const t = buyLines(e);
  assert.equal(t[0].text, 'Buy 200 YES of FDV above 1? at ≤ 0.520 (incl. 2.5% extra for fees taken in shares)'); // 200/195.1
  assert.equal(t[1].text, 'Buy 201.14 NO of FDV above 2? at ≤ 0.400 (incl. 3.1% extra for fees taken in shares)'); // ceil to 0.01
  assert.equal(fmtBuyShares(2104.001), '2,104.01');
  assert.equal(fmtBuyShares(2104), '2,104');
  const fl = feeModelLine(e);
  // USDC fee 12.646392 − 7.734784 = 4.911608; extra shares (200 − 195.1) + (201.134021 − 195.1) = 10.934021
  near(fl.usdc, 4.911608);
  near(fl.extraShares, 10.934021);
  assert.equal(fl.text, 'fee: worst case of two models — USDC $4.91 / in shares: covered by 10.94 extra shares bought');
  assert.equal(fl.rebates, REBATES_NOTE);
  assert.equal(fl.line, `${fl.text} · ${REBATES_NOTE}`);
  assert.equal(REBATES_NOTE, 'rebates not counted (conservative)');
  // the maths line charges the worse model per held share: payout − cost − USDC fee = net
  assert.equal(mathsLine(e).text.total, '$195.10 − $182.45 − $4.91 = $7.73');
  const old = { ...e };
  delete old.feeModel;
  assert.equal(feeModelLine(old), null);
  assert.equal(buyLines(old), null);
  const [s] = calDetect([[0.9, 100]]);
  assert.equal(buyLines(s)[0].text, 'Buy 100 YES at ≤ 0.900 (incl. 0.5% extra for fees taken in shares)');
  assert.equal(feeModelLine(s).text, 'fee: worst case of two models — USDC $0.45 / in shares: covered by 0.5 extra shares bought');
});
