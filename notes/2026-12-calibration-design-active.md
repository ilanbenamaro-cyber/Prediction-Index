# Edge Screener phase 2 — Calibration — design (2026-12-01)

Status: **approved by owner 2026-12-01.** Nothing here is built. This document refines
`notes/2026-12-edge-screener-design-active.md` §2 "Edge 2 — Calibration". Where the two differ, this one wins.
API facts come from a read-only probe run on 2026-12-01 (§9), and from `notes/2026-12-edge-spike-findings-review.md`.

## 1. Intent

A trader on Polymarket should be able to see, for any open market, how markets like it have historically
resolved, and get a ranked list of open markets whose **executable ask** sits outside that history by more
than fees. Example: "Sports markets priced 85–95%, 4–14 days before end, resolved YES 97% of the time
(n = 412)". Every row is labelled **statistical, not guaranteed**. Each one is recorded the first time it
appears so that phase 3 can score it publicly.

Why: this is the second of the owner's two edges (D27). Contradictions (phase 1) are rare and guaranteed.
Calibration is common and statistical. A desk will trust it only if the method is strict and the record
can't be cherry-picked. That is the reason for the strict choices below.

## 2. Goals, non-goals, anti-goals

- **Goals:** a calibration list on the screener and a calibration panel on the market page (owner: both). Bins
  are built from all eligible resolved Polymarket history. Every row is reproducible and recorded at first
  appearance.
- **Non-goals:** placing trades; alerts; a Brier score or track-record page (phase 3); venues other than
  Polymarket; per-market models (no ML: bins only).
- **Anti-goals (a failure even if it runs):** a rate shown for a bin below the minimum n; a row whose edge
  disappears after fees; a gap measured against a midpoint or a fabricated CLOB price; a bin shown as `live`
  that was never checked on data it wasn't built from; calling a calibration row guaranteed; look-ahead
  (sampling a price after the market had already closed).

## 3. Decisions (owner)

| # | Decision |
|---|---|
| C1 | **Both surfaces:** a calibration tab on `/screener` (ranked rows) and a calibration panel on the market page. The list feeds the panel. |
| C2 | **Strict over loose:** few, wide bins; a bin goes `live` only if its bias also holds out-of-sample. Missing real signals is preferred over showing noise. |
| C3 | **Approach A:** the live list rides on the existing two-speed scanner (`/api/universe` finds candidates, `/api/scan` confirms them with real books), not a separate job. |
| C4 | The playback of bins, minimum n, history scope and storage (§4, §5) was accepted as stated ("nothing missing"). |
| C5 | **No signal with < 24 h to `endDate`.** History is sampled ≥ 2 days before end (pre-game for sports); a market hours from its end is often trading on live information. |
| C6 | **Open markets need `volumeNum` ≥ $10,000** (same floor as the history) to carry a signal. Thin markets are unlike the bins. |
| C7 | **Named-outcome binaries stay excluded for now (owner, 2026-12-02)**, knowing they are ~32% of ≥ $10k markets (Oct-2025 sample), not the 1–2% §4.1 assumed. Revisit after the first live bins. |
| C8 | **Direction guard (owner, 2026-12-07; plan open question 1 (a)).** A side is rated only when it agrees with its bin's measured bias: YES only in an `over` bin, NO only in an `under` bin (no direction → neither). Reason: the full-history candidate pass found 2 of 2 signals opposite their bin (NO bought in the `over` bin sports\|0\|H1 because the asks sat above the bin's upper bound inside the band). Enforced in the signal rule, the prefilter, and the `verify-calibration` gate. |

## 4. Method

### 4.1 History (what goes into the bins)

- **Source:** gamma `GET /events/keyset?closed=true` (keyset cursor, `end_date_min/max` filters work). Events
  carry their `tags` **and** their markets in one response, so categories cost no extra calls (§4.3). Plus CLOB `GET /prices-history?market=<YES token>&fidelity=1440&interval=max` (daily, full depth;
  gotcha 12). Send a User-Agent.
- **Eligible market:** binary with outcomes exactly `["Yes","No"]` (named-outcome binaries such as
  `["Lakers","Celtics"]` are excluded: which side is "YES" is arbitrary there, and a fixed order would bake a bias
  into the bins; probe: 1–2% of markets, my call); two tokens; `outcomePrices` exactly `["1","0"]` or `["0","1"]` (that is the
  outcome; anything else, such as 50/50 or unresolved, is excluded and counted); `closedTime` ≥ 2023-01-01 (CLOB
  era; AMM-era prices behave differently); `volumeNum` ≥ $10,000; has `clobTokenIds`. The outcome is the YES
  token's settled price. Bins are built from the YES token only: NO is its mirror and must not double-count.
- **Expected size:** about 100–200k eligible markets (an estimate: one probed month had >62k closed markets, of
  which 8.3% traded ≥ $10k). The first backfill must log the real count before anything else is trusted.

### 4.2 Sampling (one market → at most three samples)

- **Horizon = days to `endDate`**, the same clock the trader sees on an open market. Horizons: **H1 ≤ 3d**,
  **H2 4–14d**, **H3 15–60d**.
- For each horizon, take the daily price at the anchor day `endDate − {2, 7, 30}` days (H1, H2, H3), at the
  UTC-date resolution the history uses.
- **No look-ahead:** a sample counts only if the anchor day is strictly before the market's `closedTime` date.
  A market that closed early simply has no sample at that horizon. This matches the open market being
  compared, which by definition has not closed yet. (Probe: `endDate` is not resolution time. The Netherlands
  PM legs end 2026-12-31 and closed 2026-02-23, and 5.4% of one month's markets closed more than 7 days early.)
- A missing price on the anchor day means no sample (never interpolate; D5/D16).
- Each sample stores the price, the series' first and last timestamps, and a sha256 of the raw series JSON, so
  a desk can re-fetch and check the sample.

### 4.3 Bins

- **Category (about 6):** `sports`, `politics`, `crypto`, `finance_econ`, `culture_tech`, `other`. **One rule for
  every era:** mapped from the parent **event's tags** (e.g. "Sports"/"NBA" → sports, "Politics"/"Elections" →
  politics), with an ordered precedence list for events carrying several. `feeType` is NOT used: it is absent on
  2024 markets (probe: 0 of 133), so using it would categorise train and test differently and void the
  out-of-sample gate. The live universe walk must keep event tags so open markets use the same rule. The mapping
  is one config file in `core/` (D3). Unmapped tags are counted and logged, never guessed.
- **Price band (12):** 0–5, 5–10, 10–20, …, 80–90, 90–95, 95–100 (percent, YES price; lower bound inclusive).
- **Bin = category × band × horizon** (about 216 bins).
- **Per bin:** n (markets), YES count, observed rate, Wilson 95% interval, mean sampled price.
- **Minimum n = 200 markets.** Below it, the bin is `collecting` and shows no rate (D16).

### 4.4 Out-of-sample gate (C2)

- **Train** = samples from markets with `closedTime` < 2025-07-01. **Test** = samples from markets closed on or
  after that date.
- A bin is **`live`** only if: train n ≥ 200 and test n ≥ 200; the train interval excludes the train mean
  price; and the test interval excludes the test mean price **in the same direction**.
- Otherwise: `collecting` (n too small) or `unconfirmed` (bias absent or reversed out-of-sample). Neither shows
  a rate in the list. The market-page panel shows the status and n only.
- **Served stats for a live bin** are computed from train ∪ test (all data). The split date, and both halves'
  n, rate and interval, are stored and shown on the market page.
- The split date is fixed in config. Moving it is a methodology change (bump `methodology.json`, D22) and needs
  owner approval, so the split can't be tuned until bins pass.

### 4.5 Signal on an open market

For an open binary market whose category, band (from its current ask) and horizon (days to `endDate`) map to a
**live** bin with rate r, Wilson interval [lo, hi] and per-share fee f(p) = `rate·p·(1−p)` (D28; unknown fee →
no signal):

- **Buy YES** if `lo − askYES − f(askYES) > 0`. EV/share shown = `r − askYES − f(askYES)`.
- **Buy NO** if `(1 − hi) − askNO − f(askNO) > 0`. EV/share = `(1 − r) − askNO − f(askNO)`.
- **Direction guard (C8):** YES only when the bin's `direction` is `over`, NO only when it is `under`.
- **Eligibility (C5, C6):** Yes/No outcomes, ≥ 24 h to `endDate`, `volumeNum` ≥ $10,000. The prefilter
  applies these before choosing which books to fetch.
- The band used is the band of the **side's implied YES price** (YES: askYES; NO: 1 − askNO), so a wide spread
  can't place the market in a friendlier bin.
- **Witness (D5/D28):** the ask must come from a real book with depth. Size = shares available at prices where
  the condition above still holds. Below `min_order_size` → shown as `below_min_order`, never as tradable.
  Stale books (>3 min) are never tradable.
- Multi-leg events: each binary leg is evaluated on its own. Legs of the same event can each appear. (Their
  outcomes are correlated; the list notes the event so the trader sees the concentration.)

## 5. Architecture (approach A)

```
 OPERATOR (local)                         VERCEL
 scripts/ops/calibration-backfill.mjs         /api/calibration-refresh (daily cron)
   gamma closed walk → prices-history        newly closed since watermark → same sampler
   → core/calibration/sample.js (pure)       → upsert samples → rebuild bins
   → calibration_samples (chunked upsert)
   → rebuild calibration_bins                   ▼
                                          calibration_bins (small, ~216 rows + version)
                                                ▼
 /api/universe (*/15): walks gamma (already) → keep single-market events too →
   core/calibration/candidates.js: gamma bestAsk/bestBid → bin → "looks outside" → candidate tokens
   → stored in the compact universe (new chunk kind)
                                                ▼
 /api/scan (every minute): books for edge tokens ∪ calibration candidates →
   core/calibration/signal.js (witness, fees, size) → calibration_current (replace)
   + calibration_events (append-only) + calibration_anchors (insert-once)
                                                ▼
 /screener  "Calibration" tab · market page calibration panel · verify-calibration gate
```

- **Universe change:** the poller currently drops events with fewer than two open markets
  (`lib/ingest/poller.mjs` `trimEvent`, `markets.length < 2`). Single-market events must be kept for
  calibration only. The structure classifier still sees multi-market events only, so phase-1 behaviour is
  unchanged.
- **Candidate prefilter:** uses gamma's `bestAsk`/`bestBid` (present on market objects) with a margin (the
  builder's call, e.g. 1¢). It only chooses which books to fetch; it never produces a signal. Signals come only
  from real books in `/api/scan`.
- **Runtime first:** before building on the universe route, measure its Vercel duration and memory (open phase-1
  debt). If single-market events push it over budget, store them as a separate chunk set, or move the prefilter
  into the scan from the stored bins. Bring that trade-off back to the owner; don't pick silently.
- **Signal record (for phase 3):** same pattern as edges (D30): `opened` / `closed` / `resized` events with
  the raw book levels walked and their sha256; the anchor is the earliest `opened`. Each event also stores the
  **bin version** and the bin stats used, so a signal is scored against the bins that were live when it was
  published, never later ones.
- **Bin versioning:** each rebuild writes a new `bins_version` (hash of samples-set + config). The daily
  rebuild may change rates. A bin that drops out of `live` closes its open signals with reason `bin_not_live`.
- **Tables (new migration, deny-all RLS, service-role only, explicit grants in the migration (gotcha 1),
  append-only by REVOKE for events/anchors like 0019):** `calibration_samples`, `calibration_bins`,
  `calibration_current`, `calibration_events`, `calibration_anchors`. A refresh watermark lives with the bins.
- **Storage:** no raw price series in Supabase. About 0.5M sample rows (≤3 per market), ~216 bin rows. Writes
  are chunked (520 lesson) and reads paged with a stable order plus a `count:'exact'` cross-check (1,000-row cap).
- **Backfill runtime:** prices-history took ~0.55 s per call sequentially. With 8 in flight, 150k calls is
  about 3 h. The backfill is resumable (watermark/cursor persisted), idempotent (upsert on market id + horizon),
  and has a `--dry-run` that writes nothing and prints counts, exclusions and a bins preview. Prod runs follow
  the hard rule: dry-run → show output → owner names the action → `--apply`.
- **Daily refresh:** a Vercel cron route, bearer-authed and excluded from session middleware (gotcha 9),
  `maxDuration` 300. It processes only markets closed since the watermark (a few hundred per day, an estimate),
  then rebuilds bins. If more are pending than fit, it does a partial batch and the watermark advances only over
  completed markets.

## 6. What the user sees

**Where the market page lives (my call):** a new route `/calibration/[marketId]` beside `/edge/[id]`, not the
existing detail view. The detail view needs a served, shape-classified record and creates browse cache records
(D11/D17), which single-market calibration candidates don't have. The panel's "where today's asks sit" fetches
the market's book at page load: display-only, witness rule applied, labelled with its time, never recorded.


**Screener, Calibration tab** (header line always visible):

```
CALIBRATION · statistical, not guaranteed      bins v3f9a · 104,212 resolved markets · split 2025-07-01
MARKET                     BUY  ASK   BIN RESOLVED      n      EV/SH   SIZE   RESOLVES  QUOTE
Lakers win vs Celtics?     NO   0.11  0.19 [.16–.22]   1,840   +5.6¢   $420    2d       0:41
Fed cuts in Jan?           YES  0.82  0.91 [.88–.94]     412   +6.1¢   $1.1k  31d       0:12
```

Sort by EV/share (default; the owner's pending sort decision for edges applies here too). Filters: category,
side, minimum EV, minimum size, resolves within N days. `below_min_order` rows are hidden by default behind the
same toggle edges use.

**Market page, calibration panel:** the market's bin (category, band, horizon), status (`live` / `unconfirmed` /
`collecting`), n, rate, interval, the train and test halves, and where today's YES and NO asks sit. For
`collecting` and `unconfirmed`, only status and n are shown. The panel also shows whether the market is on the
list right now, and links to the bin's method note.

## 7. Verification (gates)

- Hermetic tests: sampler (look-ahead cut, missing day, early close, non-1/0 outcome excluded), category
  mapping (every observed tag label), Wilson interval, out-of-sample gate truth table, signal maths
  (fees, band-by-implied-price, witness, min order), bins version determinism.
- `scripts/gates/verify-calibration.mjs [--prod]` (read-only on prod by structure, like `verify-edges`): bins
  recompute from samples to the same version; every current signal replays from its stored books and bin stats;
  anchors = earliest `opened`; no `collecting`/`unconfirmed` bin has a signal; sample count matches the
  `count:'exact'` cross-check.
- **Cross-check:** our 38 resolved prod markets run through the sampler; any outcome disagreement with gamma
  fails the gate loudly.
- **Dry run before trusting it (phase-1 lesson):** the backfill dry-run on live data, and a dry candidate pass
  over the live universe, are reviewed with the owner before any UI work. That review covers counts per bin,
  how many bins are `live`, and how many rows the list would show.

## 8. Approaches considered

- **A. Ride on the existing scanner (chosen, C3).** The universe walk prefilters candidates from gamma
  `bestAsk`. The minute scan confirms them with books and writes current/events/anchors. This reuses hashing,
  replay and verify code. Risk: the universe run grows (21–32 s locally vs a 50 s budget; Vercel unmeasured).
- **B. A separate calibration job.** Its own gamma walk and books on its own cron. Isolated from edges, but it
  duplicates a 66 s walk and a second store/verify stack that would drift.
- **C. Compute at page load.** Rejected: nothing would be recorded, so phase 3 couldn't score it.
- On strictness: loose (finer bins, in-sample 95% only) was rejected for strict + out-of-sample (C2), because
  about 216 bins at 95% produce about a dozen false "mispricings" by chance.

## 9. Probe facts this relies on (2026-12-01, read-only, home machine)

- `/markets/keyset?closed=true` is ordered by id ascending, ~580 markets/s sequential, and accepts
  `end_date_min/max`.
- Oct-2026 endDate window: >61,800 closed markets (walk not finished in 100 s), 73% sports-fee, 8.3% ≥ $10k
  volume, 99.5% resolved exactly 1/0. Early era (2020–24 sample): ~19% not cleanly 1/0.
- `/events/keyset?closed=true`: every probed event (46 in Mar-2024, 50 in Oct-2026) carries `tags`; `feeType`
  is on 0 of 133 Mar-2024 markets and 249 of 302 Oct-2026 markets. Named-outcome binaries: 1–2% of markets.
- Market `category` is empty on most markets (83% in the early sample; absent on recent). Event tags exist on
  `/events?slug=`. `feeType` is present on recent markets.
- prices-history on resolved tokens: HTTP 200, ~550 ms/call, full daily series (232 points for a 7-month market).
  Series reach ~0.9985/0.0005 before close.

## 10. Left to the builder (my calls, owner may override)

Table and column names; the anchor-day offsets inside each horizon (2/7/30); the prefilter margin; the
`resized` thresholds (reuse 25% / 0.5¢); the tag → category table (every observed label listed in config);
the method-note copy; LEDGER visual detail (D23); test fixture design. **Not** left to the builder: the split
date, the minimum n, the volume floors (history and open market), the start date, the 24 h cut-off, the signal
rule. Changing any of those needs owner
approval.

## 11. Risks

- **Correlation:** daily sports markets cluster (same league, same night), so the effective n is lower than the
  market count. Strict bins and the out-of-sample gate are the mitigation. Phase 3 is the real test.
- **Regime change:** fee changes (2025–26) and the sports boom may make pre-2025 behaviour stale. The
  out-of-sample gate catches a bin whose bias vanished.
- **Category drift:** new tag labels appear. Unmapped ones go to
  `other` and are logged, never guessed.
- **Not legal advice:** same as the phase-1 design §7. Review before any public or paid launch.
