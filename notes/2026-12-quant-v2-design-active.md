# Quant methodology v2 — design (2026-12)

Status: **active.** Rules for the seven Phase-4 changes (4.1–4.7). Each PR implements one section and fills its row in
the "changed constants + survey" table at the end. Where this note and an older design note differ on the same rule,
this note wins for the PR that implements it; locked decisions in `CONTEXT.md` (D22, D32, D34, D40) still apply unless
a section below says exactly what it replaces.

Guiding idea: a number we serve must be checkable from stored data with arithmetic a desk can redo by hand. We prefer
fewer, honest signals to more, fragile ones. Every rule below either narrows what we claim, or widens the uncertainty
we print, never the reverse.

## 4.1 Calibration v2 (`feat/calibration-v2`, migration 0032)

### What was wrong with v1

1. **Wide tail bands rate prices the samples never saw.** v1's lowest band is 0–5¢. Most of its samples sit near
   0.5¢, so the bin's rate describes sub-cent markets, yet an ask implying 4–5¢ was rated with that rate. The PR 1.11
   stopgap (`maxGapFromBinMean`, 1¢ from the bin's mean sample price) blocked the worst of it; v2 replaces it.
2. **Dead markets in the sample.** A market priced at a fraction of a cent (or 99.8¢+) at the anchor date has usually
   already been decided and is waiting on resolution. It is not a tradable state, it inflates n, and it drags the mean
   price toward the extreme.
3. **Intervals assumed independent samples.** Samples taken on the same anchor date share news (one crypto move, one
   night of games), so the plain Wilson interval is too narrow.
4. **Optional stopping.** Bins were re-tested every day, and a bin went live on the first day its test half crossed the
   line. Re-testing daily raises the false-live rate above what the out-of-sample design intended.

### Rules

- **Bands (20, YES price, lower bound inclusive, last band includes 1.0):**
  `[0, .01, .02, .03, .05, .075, .1, .2, .3, .4, .5, .6, .7, .8, .9, .925, .95, .97, .98, .99, 1]`.
  Fine near both tails, where the price-to-probability relation bends fastest; 10¢ in the middle, where it is flat.
  Bins = 6 categories × 20 bands × 3 horizons = 360.
- **Computed in SQL from the stored sample `price`.** The RPC `calibration_aggregates_v2(p_bands numeric[])` assigns
  the band from `price` with `width_bucket` against the bands passed in. No re-backfill: the stored `band` column
  (v1's 12-band index) is left exactly as it is, and the sampler keeps writing it with the v1 bands.
- **Tail exclusion in the RPC:** a sample priced ≤ 0.002 or ≥ 0.998 is not counted. The two literals live in the SQL;
  the JS twin reads the same values from `core/calibration/config.json` (`tailExclusion`), and a hermetic test fails if
  the two ever differ.
- **Clustered interval.** For each bin and each half (train, test, and the union), the RPC returns, besides n, k and the
  integer price sum, the anchor-date cluster sums: G (number of distinct anchor dates), Σm², Σk², Σmk, where m is the
  number of samples and k the YES count on one anchor date. From those, JS computes:
  - p̂ = k / n, and the cluster-robust (linearised, "sandwich") variance of the ratio estimator
    `V_cl = G/(G−1) · (Σk² − 2p̂·Σmk + p̂²·Σm²) / n²` (Cochran, *Sampling Techniques*, 3rd ed., 1977, §6 on ratio
    estimators; the same estimator Stata/R `survey` use for a proportion under one-stage cluster sampling);
  - the design effect `deff = max(1, V_cl / (p̂(1−p̂)/n))` (Kish, *Survey Sampling*, 1965);
  - the effective sample size `n_eff = n / deff`, and the Wilson interval at p̂ with n_eff in place of n. Using an
    effective sample size inside a binomial interval follows Korn & Graubard (1998, *Survey Methodology* 24(2)); Wilson
    with a design-effect-adjusted n is among the methods Dean & Pagano (2015, *J. Survey Statistics and Methodology*
    3(4)) found to keep coverage in clustered surveys.
  - **Why this and not `1 + (m̄ − 1)·ICC`:** the ICC form needs a separately estimated intra-cluster correlation and
    assumes equal cluster sizes; our anchor dates range from one sample to hundreds. The cluster-robust variance uses
    the observed spread of per-date outcomes directly, handles unequal sizes, and is exact arithmetic on four integers
    the RPC returns, so the gate can reproduce it.
  - **Edge cases:** deff is floored at 1 (never narrower than v1's interval); p̂ = 0 or 1 → deff = 1 (no spread to
    measure; Wilson's own end handling applies); G < 2 with 0 < p̂ < 1 → n_eff = 1 (one cluster carries no evidence of
    independence: maximally wide). The widened interval is used everywhere v1 used Wilson: each half's direction test
    (the live gate) and the served interval of a live bin.
- **Monthly status review.** A bin's status (live / unconfirmed / collecting) is recomputed only by a build whose UTC
  date is the 1st of a month. Every other build recomputes the numbers (n, rate, interval, mean price) but carries the
  previous build's status and direction forward unchanged, and logs nothing. Each build stamps every bin with the
  basis of its status: `review`, `held` or `baseline`.
  - **Baseline:** the first v2 build (no stored bins, or the latest stored bins were built under another calibration
    methodology version) computes status from the data whatever the date. It logs one `baseline` row per bin that is
    live, so the flip log alone reconstructs the live set from day one.
  - **Flip log:** `calibration_bin_flips` (insert-only, the 0019 pattern) gets one row whenever a review build moves a
    bin across the live / not-live line: bin key, old and new status, reason (`bias_confirmed` · `n_below_min` ·
    `bias_not_repeated` · `baseline`), the bins version and its built_at. Rows are written before the bins row, keyed
    unique on (bins version, bin key), so a retried build never loses or duplicates a flip.
  - A held build hashes the carried statuses into the bins version, so the same version always means the same bins.
  - Known gap, accepted: if the build on the 1st fails, statuses stay held until the next month's 1st.
- **Price-gap guard v2:** a level is rated only if `|implied YES − bin.meanPrice| ≤ ½ × the width of the bin's band`
  (owner knob `maxGapBandFraction = 0.5`, hashed). It replaces the 1¢ stopgap. With the fine tail bands this lets a
  4.7¢ ask be rated by the 3–5¢ band only, and only if that band's samples are centred near it.
- **Versioning.** Calibration gets its own `methodologyVersion: "2.0.0"` in `config.json`, hashed into the bins version
  with the bands, the tail limits, the gap fraction and the interval and review rules. `core/methodology.json` is not
  bumped (D32: it stamps every market record). The signal schema relaxes `band` to 0–19 (minor bump to 1.3.0, D22; it carries PR 4.2's fee fields too). The fee rule of PR 4.2 (top-up, worst of two models) applies on top of the v2 rating in the same three places.
- **Rating follows the bins, not the code.** Signals, the universe prefilter, the market panel and the gate use the
  bands and gap rule stored with the bins version they rate against. A v1 bins row keeps being read with v1 bands and
  the 1¢ guard until the first v2 build replaces it.
- **Deploy order.** Code can ship before 0032: if the v2 RPC is missing, the daily refresh logs
  `CALIBRATION V2 RPC MISSING` and builds v1 bins exactly as before (v1 RPC, v1 knobs frozen in `config-v1.json`).
- **Unchanged:** D32's minimum n of 200 per half, the 2025-07-01 split, the history scope and volume floors, and D34's
  direction guard (now judged on the clustered intervals).

### Expected effect

Fewer live bins and fewer signals. That is the intended outcome, not a regression.

## 4.2 Fee: worst of two models (`feat/fee-worst-case`)

The fee formula `rate·p·(1−p)` is documented, but not whether a buy pays it in USDC or in shares. If it is paid in
shares, a bought leg pays out `1 − rate·(1−p)` per share, which hurts cheap legs most. Until a real fill settles it,
every edge is computed under both models, both nets are stored, and an edge is tradable only if the **worse** net is
positive (`feeModel: 'worst_of_two'`, minor schema bump). The UI prints the fee line and says rebates are not counted.
Check on live gamma that `feeSchedule` still carries a per-market rate; list any category that reads `fee_unknown`.

## 4.3 Carry and the user's hurdle (`feat/carry-and-hurdle`)

A locked edge earns its net over the days until resolution, so it competes with cash. A user hurdle, default 4%/yr, set
in the URL (`?hurdle=`) and labelled "your hurdle", not a market fact. The headline edge must also clear the hurdle on an
annualised basis; edges below it stay listed with a neutral chip. Cards show the annualised figure and "locked until at
least <date>" (an end date is a lower bound on lock-up). Rows that are gross-positive but net-negative at the first step
are dust: hidden by default with a count.

## 4.4 Exposure groups (`feat/exposure-groups`)

Statistical signals that share an event or a driver (the bin's category in the same window) resolve together. The list
groups them ("12 signals ≈ 1 exposure") with an expand control. No sum of dollars across signals is ever shown.

## 4.5 Record metrics (`feat/record-metrics`)

The track record reports a hit rate with its Wilson interval and, for statistical signals, alpha = mean(outcome − price
paid − fee) with a 95% interval; observed rates are compared with the **mean ask paid**, not the bin's rate. When the
interval spans zero the page says "too early to call (n = …)". Guaranteed and statistical panels stay separate, with no
dollar totals. Re-scoring at books a few minutes after open is deferred: it needs a book archive.

## 4.6 Depth liquidity and price age (`feat/depth-liquidity-and-asof`, methodology 1.20.0, schema 2.5.0)

Confidence's liquidity tier reads executable depth within ±1¢ and ±5¢ of the midpoint from the order book of the
market's dominant leg, instead of gamma's aggregate liquidity figure. Every price a user may act on shows its age
("as of N min ago"). D14's rule that a missing half is never backfilled stays.

### Rules

- **Which book.** The dominant OPEN leg: the most-traded leg (all-time volume, else 24h) that is not closed and accepts
  orders (`core/fetch.js leaderLeg`, the same leader D14 uses). Its CLOB `/books` entry is fetched once per compute
  (one POST, one token). The serve path did not fetch `/books` before this PR (it reads `/midpoints` and `/prices`);
  the scan's books are not persisted per market, so the market compute makes its own call.
- **Mid and depth.** Mid = (best bid + best ask) / 2 of that book. Per side, depth = Σ price × size ($ notional) of the
  levels within ±1¢ and ±5¢ of mid, band edges inclusive. **Executable depth** at a band = the thinner of the two
  halves (a trader has to get in and out). Stored as `derived.liquidity.depth { token_id, as_of, mid, spread, bid_1c,
  ask_1c, bid_5c, ask_5c }`, outside `raw_inputs` (never hashed, D2).
- **Tiers (ticket sizes, fixed in $):** HIGH = ≥ $1,000 within ±1¢ AND ≥ $10,000 within ±5¢; MEDIUM = ≥ $1,000 within
  ±5¢; LOW = below. Worst-of with windowed volume in LIQUIDITY; never touches RELIABILITY.
  - **Why fixed $ and not tertiles.** A tier should say whether an order of a given size fits near the price both ways.
    Population tertiles move whenever the market mix moves and would call a $43 book "medium" (the ±1¢ p33). The
    survey is used to check what share of live boards each cut catches, not to place the cuts.
- **Missing data (D14).** A book with no bids or no asks has no midpoint (D5 witness), so it has no depth reading; a
  failed `/books` call likewise (logged `[depth]`). Then `derived.liquidity.depth` is omitted and no depth tier is
  added. Neither the other half, the other band nor gamma's figure stands in for it.
- **gamma's figure** (`derived.liquidity.book_depth`) stays in the record for display; no tier reads it.
- **Price age.** Market pages print "as of N min ago" (minute resolution, from the record's `fetched_at`) next to
  each headline price and in the heading of every price table (thresholds, buckets, outcomes, touch probabilities,
  dates, windows, one-sided quotes). Resolved records show none (settled prices, not quotes).

### Survey (`scripts/dry/depth-survey.mjs`, 2026-12-18 19:41 UTC, read-only)

Set: the 7 markets on any dev watchlist (2 had a two-sided dominant-leg book; 5 are resolved, all-closed or
one-sided), topped up with every 2nd of the top 200 open gamma events by 24h volume until 50 more had a two-sided
book (72 tried; 25 skipped as one-sided: mostly same-day sports and exact-score boards whose leader leg has no bids,
plus the 2028 presidential and Democratic-nominee boards, whose most-traded leg is now a dead longshot). n = 52.

| Executable depth (thinner half) | p10 | p25 | p33 | p50 | p67 | p75 | p90 | max |
|---|---|---|---|---|---|---|---|---|
| ±1¢ | $1 | $8 | $43 | $120 | $462 | $847 | $4,128 | $33,270 |
| ±5¢ | $10 | $133 | $196 | $890 | $3,220 | $9,328 | $38,754 | $677,258 |
| gamma `liquidity` (old input), same legs | $32,501 | $47,236 | $58,021 | $85,821 | $116,149 | $147,184 | $309,641 | $978,065 |

Spread of those books: p25 0.2¢, p50 0.6¢, p75 1.0¢, p90 2.0¢.

Tiers on the same 52: new **10 HIGH / 15 MEDIUM / 27 LOW**; the old gamma-liquidity tiers were 22 / 28 / 2. Cross-tab
(old → new): high→high 8, high→medium 8, high→low 6, medium→high 2, medium→medium 7, medium→low 19, low→low 2. Gamma's
aggregate figure overstated what can be done near the price on most boards; the new tier is stricter by design.
Alternatives measured on the same set: ±1¢ $500 / ±5¢ $5k / ±5¢ $200 → 12 / 22 / 18; ±1¢ $5k / ±5¢ $25k / ±5¢ $2k →
5 / 16 / 31.

Known gap, accepted: the dominant leg is the most-traded one, which on an old multi-outcome board can be a dead
longshot (2028 boards above); then the board gets no depth tier at all rather than another leg's.

## 4.7 Curve quality (`feat/curve-quality`, methodology 1.21.0, schema 2.6.0)

PAVA weights become 1 / max(spread, one tick) for survival and timing curves (the pinned record's config keeps its
volume weights; parity stays 4/4). Timing windows carry bounds `[bidᵢ − askᵢ₋₁, askᵢ − bidᵢ₋₁]` clamped to [0, 1].
Per-window hazard = window probability ÷ (1 − cumulative before), computed display-side with its bounds. No
interpolation (D37). New schema fields are omit-when-absent.

### Rules

- **Weights.** w = 1 / max(ask − bid, MIN_TICK), MIN_TICK = 0.001 (Polymarket's finest tick; a non-locked two-sided
  book's spread is never below its own tick, so the floor binds only on a locked book). A leg with no two-sided quote
  (last trade, settled, one-sided) weighs 1, the widest spread. Applies to GENERIC survival ladders (threshold parser
  `money`: the curve and the bid/ask median band) and to deadline timing curves (the fit and the bid/ask band).
  Pinned configs keep volume weights (D2). A price-only day (no rung with a two-sided quote, e.g. backfill history)
  keeps volume weights, since there is no spread to read.
- **Window bounds** from the raw quotes: window i = [bidᵢ − askᵢ₋₁, askᵢ − bidᵢ₋₁] clamped to [0, 1]; the cumulative
  before the first live window is 0 (the start, or a date that settled No); the open last window ("after the last
  date or never") is [1 − ask_last, 1 − bid_last]. Omitted when a needed bid or ask is missing (never filled in).
  Deadline legs store their raw bid/ask (omit-when-absent) so the page can bound the hazard.
- **Hazard (display only, `lib/deadline-cdf-format.mjs windowHazards`).** h = p ÷ (1 − cumulative before), with
  low = bounds.low ÷ (1 − bid before) and high = bounds.high ÷ (1 − ask before), clamped to [0, 1]. Shown as "if not
  before: 12.0% (10.0%–14.0%)" next to each window's "quotes allow" range. None for the open last window (not a
  span of time). Only the windows the record gives; nothing between dates (D37).

### Evidence (2026-12-19)

- `scripts/dry/time-cdf-dry.mjs` run concurrently on the 4.6 tip and on 4.7: proven boards 240 → 240, curve legs
  680 → 680, not-comparable legs 34 → 34, identical shape-change lists, 0 violations both. (240, not 242: the live
  board set moved since 2026-12-17; both runs see the same 240.) The proof never reads prices, so the weights cannot
  change it. In the 8 sampled boards common to both runs, 3 had window probabilities move (max 5.07 pp, Ronaldo
  1000th goal; the others ≤ 0.07 pp), medians unchanged; 43 of 43 windows carry bounds.
- Five live boards (4.6 tip → 4.7): H100 rental (survival) unchanged (no inversion); OpenAI IPO cap (survival) median
  unchanged, bid/ask band [1.0653, 1.4100] → [1.0689, 1.4106], 3 of 7 rungs re-pooled; qfex token (deadline) windows
  17.3 / 9.0 → 19.8 / 6.5 % for the two inverted dates, median and band unchanged; Iran leadership and Newsom
  (deadline) no inversion, numbers unchanged, bounds added (e.g. Newsom 56.0 % [32.0–80.0]).

## Changed constants + survey

| PR | Constant | Old | New | Survey / evidence |
|---|---|---|---|---|
| 4.1 | calibration bands | 12 (0, .05, .1 … .9, .95, 1) | 20 (see 4.1) | prod samples, 2026-12-18 dry pass (v2 computed in JS from the 193,005 stored samples, baseline status): live bins 2 → 1 (`sports\|0\|H1`, n 747); candidate-pass signals 142 → 3; re-run 2026-12-19 with the PR 4.2 fee rule and the tail-ask refusal on the live books: 118 → 0 |
| 4.1 | tail exclusion | none | price ≤ 0.002 or ≥ 0.998 excluded | 14,182 of 193,005 prod samples (7.3%) excluded |
| 4.1 | interval | Wilson (iid) | Wilson at n_eff (anchor-date clusters, deff ≥ 1) | the one live v2 bin measured deff 1.00 (train 1.00, test 1.00) |
| 4.1 | status review | every build | builds on the 1st (UTC) only; flips logged | — |
| 4.1 | price-gap guard | 1¢ from bin mean | ½ band width from bin mean | see the bands row (same dry pass) |
| 4.1 | calibration methodologyVersion | (none) | 2.0.0 | — |
| 4.2 | fee model | USDC only | worst of USDC / shares | |
| 4.3 | hurdle default | none | 4%/yr (user-set) | |
| 4.6 | liquidity depth input | gamma aggregate `liquidity` (dominant leg) | `/books` executable depth ±1¢/±5¢ of mid, thinner half (dominant open leg) | survey above: gamma p50 $85,821 vs ±1¢ p50 $120 / ±5¢ p50 $890 on the same 52 legs |
| 4.6 | liquidity depth tiers | HIGH ≥ $100k, MED ≥ $10k (gamma $) | HIGH ±1¢ ≥ $1k AND ±5¢ ≥ $10k; MED ±5¢ ≥ $1k; LOW below | `depth-survey` 2026-12-18, n = 52 (2 dev-watched + 50 gamma top-200): 10 / 15 / 27 (old 22 / 28 / 2) |
| 4.6 | methodology / schema | 1.19.0 / 2.4.0 | 1.20.0 / 2.5.0 (`derived.liquidity.depth`, optional) | — |
| 4.7 | PAVA weights (generic survival, timing) | lifetime $ volume | 1 / max(spread, 0.001); no two-sided quote → 1; price-only day → volume; pinned → volume | time-cdf-dry 2026-12-19: 240 → 240 boards, 680 → 680 curve legs |
| 4.7 | timing window bounds / hazard | none | bounds [bidᵢ − askᵢ₋₁, askᵢ − bidᵢ₋₁] in the record; hazard display-side | 43 / 43 sampled windows bounded |
| 4.7 | methodology / schema | 1.20.0 / 2.5.0 | 1.21.0 / 2.6.0 (`windows[].bounds`, deadline legs `bid`/`ask`, optional) | — |
