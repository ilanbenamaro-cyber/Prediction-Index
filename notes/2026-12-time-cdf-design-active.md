# Time-CDF ("when will it happen") — design

Status: active · approved by the owner 2026-12-17 (approach "Run with your design", coverage option B, design "Approve")

## Intent and why

Polymarket ships many boards as **cumulative deadline ladders**: "Russia × Ukraine ceasefire by Mar 31 / Jun 30 /
Dec 31?", "When will Bitcoin hit $150k?". Each later date includes every earlier one. 462 such boards are live
(2026-12-17), including many of the platform's largest by volume. The site was built for one-winner boards, so today
a ladder either shows raw prices behind a "Cumulative deadlines" notice (`components/zones/CategoricalDetailView.tsx`,
verdict `nested_deadline` in `core/categorical.js`) or, when every leg names a dollar amount, is mis-parsed as a
degenerate survival curve (the `[shape-tripwire]` duplicate-thresholds warn). Since July this has been recorded as
the biggest product gap ("time-CDF EPIC").

The goal is D27's: give traders the best read on these markets. Phase 1 (this doc) turns a ladder into the
market's **implied timing distribution**: the chance the event happens by each date, the chance per window, the
window holding the market's median, and how that has moved. Phase 2 (separate design, later) runs calibration on
these ladders, which needs the phase-1 curve.

## Goals

- A new market shape, `deadline_cdf`, served on `/markets?m=<slug>` (and the watchlist) for every deadline ladder
  whose nesting is proven by the rules text.
- Show: the cumulative curve, the chance per window, the median window, order breaks, and 7d/30d movement.
- Every number traceable to the hashed raw inputs, like every other shape (D2 recipe unchanged, D3, D10).

## Non-goals

- Calibration / statistical signals on ladders (phase 2).
- Threshold-nested boards ("1450+ / 1470+"); they keep today's route.
- Opening the 165 deadline boards the D33/D36 rules gate (survey 2026-12-17: they produced no edge ≥ $1 since 12-08).
- Any change to the edge screener, its classifier rules, or `/api/scan`.

## Anti-goals (a failure even if it works)

- **A number the market did not price.** No interpolation inside a window, no extrapolation past the last date, no
  hazard model. "After the last date" is shown as one lump (1 − F(last)), never spread out.
- **Calling an un-nested board nested.** A board whose rules don't prove nesting must never get a curve: wrong
  nesting turns raw prices into a fabricated distribution (the 5.6 lesson).
- **Silently smoothing a contradiction.** A later date priced below an earlier one is shown as an order break and
  linked to the screener, not hidden by the isotonic fit.
- Regressing any existing shape: SpaceX parity 4/4 and every existing shape's derived output stay byte-identical.

## Constraints (from locked decisions)

- D11: a new shape = fetcher + builder + schema branch + route. D12/D13 branch-order safety applies to the router.
- D15: new `derived` fields are omit-when-absent. D22: a new kind branch bumps `schema_version` 2.1.0 → 2.2.0;
  the new formula bumps methodology 1.14.0 → 1.15.0.
- D4/D5/D6: per-leg price = the existing `priceLeg` chain (settled price / last trade with side / midpoint over a
  live two-sided book); a leg with no witnessed price is skipped, never filled.
- D1: everything here is Tier 1 (market-derived). Nothing needs `derived.scenarios`.
- Gotcha 12: classifier work is proven by a live dry run over the universe, not only by fixtures.

## Approaches considered

1. **Extend the guarded categorical path** (add a curve to `nested_deadline` records). Cheapest, but that verdict
   comes from question-text monotonicity of *prices*, not from rules, so a board would get a curve on price
   evidence alone. Rejected: it is the anti-goal above.
2. **New shape routed by the edge classifier's proven deadline family** (chosen). Reuse
   `classifyEventStructure` (family `deadline`) and the D33/D36 rules checks already used to mark edges
   `deadlineVerified`. Nesting is proven from text before any price is read, consistent with D11/D29.
3. **A screener-side timing table** (compute curves in `/api/scan` for all 462 boards). Broad coverage, but the
   scan budget is tight (P95 18 s of 60 s) and it skips the market page, provenance and history. Left for phase 2
   if calibration needs it.

## Design

### Routing

The router checks for a proven ladder **first**, before touch/bucket/survival: the event classifies as family
`deadline` via `classifyEventStructure` (which already requires every leg to pass the D33/D36 rules in one form,
`structure.rulesWindow`), **and** the legs that form the curve pass `deadlinePairVerified` pairwise in both
directions (this carries the 10-minute creation rule for the window form). Otherwise the board keeps its current
route unchanged. Proven bare "hit $X by date" boards move off the degenerate survival path; "reach/dip to $X"
boards are already `directional_touch` and are only affected if they prove as ladders first.

Which legs form the curve (**owner, 2026-12-17: option B**): the largest group of legs whose every pair passes
`deadlinePairVerified` both ways, and at least 2 of them. Ties: the group with the most volume, then the earliest
creation. Legs outside the group are listed under the curve as "not comparable" with the reason (created more than
10 minutes apart from the others) and never enter windows, median or movement. Live count 2026-12-17: 242 boards
(23 with ≥ $100k traded), 743 of 860 legs; option A would cover 217 (11), option C 297 (44).

Signature change (builder-check finding): `marketShapeFromMarkets(markets)` sees only the markets array, but
`classifyEventStructure` needs the whole gamma event (`id`, `negRisk`, `slug`, per-leg `description`,
`createdAt`, `startDate`). The router takes the event; `classifyMarketShape`, `lib/compute.mjs` (routing at
`:117` and the `buildMinimal*` switch at `:315`) and every other caller change with it. These fields are routing
evidence only and do **not** enter `raw_inputs` (D2's recipe stays frozen).

**Sticky proof (my call).** `classifyEventStructure` keeps only active, open, order-accepting legs, so a leg drops
out of the proof once its date passes, and a board with < 2 live legs would fall back to another shape mid-life.
So the proof is taken once, while ≥ 2 legs are live, and stored with the market (`markets` row metadata: the
proven leg ids, rules form, proven-at time). Later fetches route by the stored proof, re-prove only the live legs
(a live leg that now fails → the board drops to its old route and the stored proof is cleared, loudly), and keep
closed/settled proven legs in the curve priced by the `priceLeg` chain (D6). This is what makes `settled`,
`happened` and history continuity reachable. Legs added to the event after the proof are proven against the
stored legs before they join.

**Leg dates (my call).** A leg's `deadline` = the date in its question, at 11:59 PM ET; a month-only date means
the last day of that month, a year-only date means Dec 31 (not `parseByDeadline`'s sort key, which uses day 28
and is only an ordering key). Cross-check against gamma `endDate`: more than 2 days apart → that leg is left out
of the curve and the mismatch is logged loudly. "Before <date>" means 11:59 PM ET the day before.

### Record (`derived`, kind `deadline_cdf`)

- `legs[]` sorted by deadline: `label`, `deadline` (ISO date), `raw_probability`, `adjusted_probability`,
  `volume`, `midpoint_source`, `settled` (omit when false).
- `adjusted_probability` = weighted PAVA (existing `pava` in `core/stats.js`; weight = volume, 1 when missing or
  0; no floor) forcing F non-decreasing in time. Same machinery as survival, mirrored direction.
- `windows[]`: `{ from, to, probability }` — first window from the record's `fetched_at` (or, if the first leg has
  settled, from that leg's date) to deadline 1, then between consecutive deadlines, then
  `{ from: last, to: null, probability: 1 − F(last) }` labelled "after <last date> or never".
- `median`: `{ window_index }` of the window where adjusted F first reaches ≥ 0.50, or `{ beyond_last: true }`.
  Plus `band`: the same computation on the isotonic best-bid and best-ask curves (as `medianBand` does), each a
  window index; omitted without a two-sided book.
- `order_breaks[]` (omit when none): adjacent legs where raw later < raw earlier by more than **0.5 pp** (my call: below that it is quote noise;
  `FLOAT_EPS` 1e-9 would flag every stale tick); each `{ earlier, later, gap }`. The page links an order break to `/edge/<id>` when a current
  screener edge exists for the event (lookup by event id, display-side).
- `happened` (omit when false): any leg settled YES → all later legs are YES; the view says "happened by <date>"
  and shows no forward windows.
- `confidence`, `freshness`, `narrative`, `total_volume`, `liquidity`: as the other shapes compute them.
- `timing.basis`: `{ rules_form: 'window'|'by', legs_priced, legs_total }`.
- Minimum: ≥ 2 priced legs with distinct deadlines, else the record carries the raw legs and `windows` is omitted
  (honest-and-blank).

### History and movement

The history entry for this kind stores `legs[]` (raw + adjusted) and `median`. Movement on the page = per-leg
change in adjusted probability over 7d / 30d and the median window then vs now, read from existing history rows;
"collecting" when there is not enough history (D16). **Watchlist / velocity number (my call):** the chance by
the last date, adjusted, the same number today's `nested_deadline` headline uses (`lib/market-history.mjs:49`), so
existing watchlist rows keep a continuous line. Backfill (D18, `prices-history` fidelity 1440) works per leg
unchanged; confidence stays capped at MEDIUM for reconstructed rows.

### Page (`/markets?m=` for this kind)

```
Ceasefire by…?                                   trust bar (as-of · methodology · sha256)
Chance it happens by each date          Median: between Jun 30 and Dec 31 (range: Mar 31 – after Dec 31)
  Jan 31  ██░░░░░░░░  8%   (+2 pp 30d)
  Mar 31  ████░░░░░░ 21%
  Jun 30  ███████░░░ 38%
  Dec 31  █████████░ 55%
Chance per window:  now–Jan 31 8% · Jan–Mar 13% · Mar–Jun 17% · Jun–Dec 17% · after Dec 31 or never 45%
⚠ Order break: Jun 30 priced 2 pp below Mar 31 → see edge
```

Look and components follow D31 (Inter + Plex Mono, cards; amber/green/red reserved for their D31 meanings, so the
curve uses the neutral data colour). A how-it-works entry explains the timing view in plain words.

## Verification (pass/fail)

- Hermetic: unit tests for routing (proven / unproven / "hit $X by" / mixed), PAVA direction, windows sum to 1,
  median and band, order breaks, happened, < 2 legs; SpaceX parity 4/4; every existing shape's fixtures unchanged.
- Live dry run (read-only script): over the live universe, count boards routed to `deadline_cdf`, list every board
  whose shape changes vs `main` (expected: only proven deadline ladders), and print 10 sample records for by-eye
  reading.
- `verify-*` gates touched by records (`verify-plausibility`) still pass on dev; a visual check at 1440×900 and
  375×812 with 0 console errors.

## Coverage options considered (owner chose B)

Live count 2026-12-17 (read-only): 297 ladders pass the rules text; 44 of them have ≥ $100k volume. The window form
also needs legs created within 10 minutes of each other (a leg added later has a shorter window, so it is not
strictly nested with the others).

| Option | Boards | ≥ $100k | What the curve shows |
|---|---|---|---|
| A. Every leg must verify against every other | 217 | 11 | all dates, or no curve |
| **B. The largest group of legs that verify together (chosen)** | 242 | 23 | most dates (743 of 860 legs); left-out dates listed as "not comparable" with the reason |
| C. Rules text alone | 297 | 44 | all dates; late-added legs nest only approximately |

## Left to the builder

File layout, function names, test structure, the exact narrative wording, how the page loads the screener edge id,
and the dry-run script's output format.

## Phase 2 (not in this doc)

Calibration on ladders: do deadline markets misprice "Yes" as the date runs out? Needs resolved ladder history and
this curve; statistical and amber only (D32 rules). Its own design.
