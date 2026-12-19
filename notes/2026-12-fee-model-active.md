# Fee model: worst case of two, with top-up sizing (PR 4.2, owner item O4)

Status: active. Shipped in `feat/fee-worst-case`. Replaces the "fee model unconfirmed" caveat (DQ P1-1) until the
owner's $1 taker fill (O4) shows which asset the buy fee is taken in. When it does, pin that model in a test and drop
the other (a one-line PR; with fees in USDC the top-up disappears, with fees in shares the USDC fee does).

## The two models

Polymarket publishes the taker fee as `fee = rate · p · (1 − p)` per share (exponent 1, taker only, per-market `rate`
from gamma `feeSchedule`). It does not say whether a buy pays that fee in USDC or in the shares bought.

| | Model (a): fee in USDC | Model (b): fee in shares |
| --- | --- | --- |
| Per share bought at price `p` | pay `p + rate·p·(1−p)` USDC, hold 1 share | pay `p` USDC, hold `1 − f_s` shares |
| Fee | `rate·p·(1−p)` USDC | `f_s = rate·(1−p)` shares (the USDC fee converted at the fill price: `rate·p·(1−p) / p`) |
| A winning share bought pays | 1 | `1 − rate·(1−p)` |

Code: `lib/ingest/fees.mjs` (`feeFnFromSchedule` = (a), `shareFeeFnFromSchedule` = (b), `feeModelsFromSchedule` =
both); the pure maths sits in `core/edges/fee-models.js` (core cannot import lib).

## The rule (owner ruling): one ticket, guaranteed under both

For a basket that must deliver `q` shares of each leg (payout `P` = 1 for pairs, `n − 1` for an exclusive set):

- **Shares needed.** At a level priced `p` a share bought delivers `1 − f_s(p)` under (b). To deliver `dq` there, buy
  `dq / (1 − f_s(p))`. `f_s` is constant within a level, so the walk runs each ladder in delivered units (a level of
  size `s` holds `s·(1 − f_s)` delivered shares): exact, no fixed point. A top-up that does not fit in a level spills to
  the next level of that leg; the walk stops at book depth, so `q` shrinks if the depth is not there.
- **Share model:** every leg delivers ≥ `q`, so `netShareFee = q·P − cost`, where cost is what the topped-up order pays.
- **USDC model:** every leg holds `q'_i ≥ q` and pays the USDC fee on `q'_i`; the extra shares are not counted (they only
  add payout): `netUsdcFee = q·P − cost − Σ rate·p·(1−p)·q'`.
- `net = min(netUsdcFee, netShareFee)` (always the USDC one at this sizing); tradable only if `net > 0`, else
  `net_not_positive`; D28's reason order is unchanged.
- **Walk steps:** step 1 needs `P − Σ p/(1 − f_s) > 0` (a basket that loses before the USDC fee even with the top-up is
  not an edge, as a pre-fee loss never was); later steps need `P − Σ (p + rate·p·(1−p)) / (1 − f_s) > 0`. With zero
  fees this is exactly the pre-4.2 walk.

Stored on the edge (`core/edges/detect.js`): `feeModel: 'worst_of_two_topup'`, `shares` = `q` (held per leg),
`legShares` = shares to buy per leg, `perShareCost` = cost / `q`, `netUsdcFee`, `netShareFee`, `net`. The ticket prints
"Buy 2,104 NO of B at ≤ 0.954 (incl. 2.1% extra for fees taken in shares)" per leg (shares rounded up to 0.01, limit =
deepest walked ask), plus "fee: worst case of two models — USDC $x / in shares: covered by N extra shares bought ·
rebates not counted (conservative)".

The equal-share version (buy `q` of each leg; under (b) the worst `P` legs are the sole winners and lose their shares)
is kept only as an internal cross-check (`walkBasket(..., { worstOfTwo: true })`, the dry run); it is never served.

**Calibration (one leg).** Buy whole levels; held `q = Σ s·(1 − f_s)`, bought `buyShares = Σ s`. Per held share:
`perShareCost = cost/q`, `perShareFee = USDC fee/q`, `evShareFee = r − perShareCost`, `evUsdcFee = r − perShareCost −
perShareFee`, `evPerShare = min` (the USDC one), `edgeAtBound = b − perShareCost − perShareFee`; a level is rated only
while `b − (p + fee)/(1 − f_s) > 0`. The `findCandidates` prefilter ranks on the same bound.

## Worked examples (the tests)

Rate 0.05 everywhere.

1. **YES 87¢ + NO 9.8¢, 100 of each on the book.** `f_s`: YES `.05·.13 = .0065`, NO `.05·.902 = .0451`. Held capacity:
   YES 99.35, NO 95.49, so `q = 95.49`; buy YES `95.49/.9935 = 96.11`, NO 100. Cost `96.114746·.87 + 9.8 = 93.42`;
   share-model net `95.49 − 93.42 = $2.07`; USDC fee `96.11·.005655 + 100·.0044198 = $0.99`; net **+$1.08**, tradable.
   The equal-share view (100 each, NO the sole winner: `3.20 − 4.51`) said −$1.31.
2. **YES 88.8¢ (200 on the book) + NO 9.8¢ (100): flips.** Hold 95.49, buy YES 96.03 / NO 100; cost $95.07; share-model
   net +$0.42; USDC fee $0.92; net **−$0.50** → `net_not_positive`. The pre-4.2 rule (100 each, USDC only) said +$0.46.
3. **Two levels.** YES 50¢ ×100 then 52¢ ×100, NO 40¢ ×300. Step 1 holds 97.5 (YES 100 @.50, NO 100.52 @.40). Step 2:
   `(.52 + .01248)/.976 + (.40 + .012)/.97 = .9703 < 1`, holds 97.6 more (YES 100 @.52, NO 100.62); YES is exhausted.
   Held 195.1, buy 200 / 201.13, cost $182.45, share-model net $12.65, USDC fee $4.91, net **+$7.73**.

DQ P1-1 quoted "0.9¢ modelled" for the 9.8¢ NO leg under (a); the formula gives 0.44¢ (`0.05·0.098·0.902`). Its 4.5¢
share loss is right for an equal-share basket.

## Rule versioning (verify-edges / verify-calibration)

Rows computed before this PR carry no `feeModel`. Both gates replay every row under the rule it was computed under:
`feeModel: 'worst_of_two_topup'` → the top-up walk, re-deriving `shares`, `legShares` (or `buyShares`), both nets and
`net`; no `feeModel` → the old USDC-only walk. Failing old rows for predating the rule would turn the gate red for as
long as an old edge stays open and says nothing about whether today's scan is right. `verify-edges` instead notes how
many old tradable rows the new rule would flip on their stored books (only the prefix the old walk touched is stored,
so that verdict can only be pessimistic). Schemas: edge 1.1.0 (first version stamp, additive), calibration signal 1.2.0.

## Gamma survey (2026-12-18)

Every fee-enabled market still carries `feeSchedule {exponent: 1, rate, takerOnly: true, rebateRate}` plus `feeType`;
`makerBaseFee`/`takerBaseFee` are still present (ignored). 500 top-volume open markets (470 fee-enabled) plus 8,000 more
via `/markets/keyset`:

| feeType | rate | rebateRate |
| --- | --- | --- |
| sports_fees_v3 | 0.05 | 0.15 |
| politics_elections_fees, tech_fees, finance_prices_fees, general_fees | 0.05 | 0.25 |
| economics_fees, culture_fees, politics_fees, weather_fees, mentions_fees | 0.01 | 0.25 |
| crypto_fees_v2 | 0.01 | 0.20 |
| zero_fees | 0 | 0 |

No category reads `fee_unknown`: no fee-enabled market had a missing schedule, another exponent or `takerOnly: false`;
non-fee markets have `feesEnabled: false` and no schedule.

## Impact on prod (2026-12-18, read-only)

`node scripts/dry/fee-worst-case-dry.mjs --prod` (current rows re-priced on live books):

- Guaranteed: 38 current edges; 18 tradable under the old rule, **18 under the top-up rule**, 8 under the equal-share
  cross-check. The 10 FDV-ladder pairs the equal-share rule killed (Metamask ×5, Ostium ×2, Ink, Abstract, Printr) all
  stay tradable, at 36–95% of their old net (e.g. Ink `9e709db5` $1.72 → $1.58, buying 1,387.3 YES / 1,373.55 NO to
  hold 1,373.48; Printr `34f6fe0e` $0.041 → $0.015). Zero-fee boards (B200/H200) are unchanged.
- Calibration: 175 current signals; 145 still rate on live books under the old rule, 144 under the top-up rule (1 flip:
  a NO at 99¢, old EV 0.67¢).
- `verify-edges --prod`: PASS, 39 pre-4.2 rows checked under their own rule; 0 tradable rows would flip under the new
  rule on their stored books.
