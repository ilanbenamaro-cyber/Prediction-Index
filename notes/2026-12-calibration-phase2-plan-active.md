# Calibration (Edge Screener phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build calibration bins from resolved Polymarket history and publish a recorded, witness-backed list of open
markets whose executable ask beats their bin's pessimistic resolve rate after fees, plus a per-market calibration page.

**Architecture:** Pure maths in `core/calibration/` (category, stats, sampler, bins, signal). History enters via an
operator backfill script and a daily refresh cron. Both write `calibration_samples` plus a processed-market ledger
(`calibration_markets`); bins are aggregated in SQL (RPC) and versioned in `calibration_bins`. Live signals ride on the
existing two-speed scanner: `/api/universe` stores calibration candidates **and the live bins they were chosen with**
next to structures, and `/api/scan` — after the edge write, in an isolated step with its own book fetch — confirms them
with real books and writes `calibration_current` / `calibration_events` / `calibration_anchors` through the same log
pattern as edges.

**Tech Stack:** Next.js 15 App Router + TypeScript, Node ESM (`.mjs` + `.d.mts`), `node:test`, Supabase
(supabase-js, PostgREST, SQL migrations applied by hand), ajv 2020.

**Spec:** `notes/2026-12-calibration-design-active.md` (approved 2026-12-01). Context: `CONTEXT.md` D1–D30, gotchas 1–15.

## Global Constraints

- History eligibility: outcomes exactly `["Yes","No"]`; `outcomePrices` exactly `["1","0"]` or `["0","1"]`;
  `closedTime` ≥ `2023-01-01T00:00:00Z`; `volumeNum` ≥ 10000; has two `clobTokenIds`. YES token only.
- Horizons: `H1` = days-to-end ≤ 3, `H2` = 4–14, `H3` = 15–60; anchor days `endDate − 2d / 7d / 30d` (UTC date).
- No look-ahead: a sample exists only if its anchor UTC date < `closedTime` UTC date. Missing anchor-day price → no sample.
  The daily price of a UTC date is the **earliest** point stamped on that date (the ~00:00 UTC tick; see probe facts).
- One Yes/No predicate for history and live: `outcomes` parses to exactly `["Yes","No"]` (case- and order-sensitive).
  Do not reuse phase 1's case-insensitive `isYesNo` for calibration.
- Bands (YES price, lower bound inclusive, last band includes 1.0): `[0,.05) [.05,.10) [.10,.20) [.20,.30) [.30,.40)
  [.40,.50) [.50,.60) [.60,.70) [.70,.80) [.80,.90) [.90,.95) [.95,1]`.
- Categories: `sports, politics, crypto, finance_econ, culture_tech, other`, from **event tags only**, one rule for every era.
- Minimum n = 200 markets per half. Split date `2025-07-01T00:00:00Z` (by `closedTime`). Wilson z = 1.96.
- `live` ⇔ train n ≥ 200 ∧ test n ≥ 200 ∧ train interval excludes train mean price ∧ test interval excludes test mean
  price on the same side. Served stats for a live bin = train ∪ test.
- Signal (live bins only): YES if `lo − askYES − fee(askYES) > 0`; NO if `(1 − hi) − askNO − fee(askNO) > 0`.
  Band = band of the side's implied YES price (YES: askYES; NO: 1 − askNO), taken from the **real book's best ask** at
  scan time, never from the candidate's gamma quote. `fee(p) = rate·p·(1−p)`; unknown fee → no signal (no row at all).
- Open-market eligibility: Yes/No outcomes, `endDate − now ≥ 24 h` (C5), `volumeNum ≥ 10000` (C6), live bin.
- Labels: every calibration surface shows the exact text `statistical, not guaranteed`. Sub-minimum bins show `collecting`
  and no rate; failed out-of-sample bins show `unconfirmed` and no rate.
- Owner-only knobs (constants in `core/calibration/config.json`, never tuned in code): split date, min n, both volume
  floors, start date, 24 h cut-off, signal rule. Changing any of them bumps `core/methodology.json` (D22).
- Hard rules from CONTEXT apply: never fabricate; witness rule; paged reads with stable order (1,000-row cap); chunked
  writes (520); explicit grants + REVOKE append-only in migrations; prod scripts read-only by structure; prod writes
  = dry-run → show → owner names action → `--apply`; after any `core/`/pipeline change run full `npm test` + `npx tsc
  --noEmit` + clean build; UI change gets a Playwright check (0 console errors). Commit per task on branch
  `feat/calibration-p2`; never push without the owner's OK.

## Probe facts added in plan review (2026-12-02 UTC, read-only; re-check if behaviour looks different)

- `prices-history?fidelity=1440&interval=max`: one point per UTC date at ~00:00:03–00:00:50, equal to the hourly series
  at the same `t` (a point-in-time price, not a forward daily bucket). Open tokens carry an extra trailing "now" point
  on the current date; whole dates can be missing (2026-11-30 was, on three tokens). A resolved token re-fetches
  byte-identical.
- Market `closedTime` looks like `2025-03-03 18:30:50+00` (also with microseconds); Node's `Date.parse` accepts both.
  Event `closedTime` is ISO. Fixtures must use the real formats.
- `/events/keyset?closed=true&order=closedTime&ascending=false` pages cleanly (400 events, no duplicates, monotone).
  `end_date_min/max` filter on the **event's** `endDate`.
- 64 of the first 100 **open** events contain closed legs (211 markets). These never appear under `closed=true` until
  the whole event closes.
- Sports Yes/No markets ≥ $10k: `endDate` = `gameStartTime` (p10–p90 = 0 h, n = 208); they close ~4 h later. So
  `endDate − 2d` is pre-game. (Named-outcome moneylines use `endDate` = game + 7 d, but they are excluded anyway.)
- `/markets/{id}` has no `events` and no tags; the list form `/markets?id=` carries `events[0].id`; `/events/{id}` carries `tags`.
- Open markets carry `volumeNum` and `bestAsk`; `bestBid` is absent when there is no bid.

## Review Focus

1. **Open market with no fee schedule or an exponent ≠ 1** → no signal (not a zero-fee signal). Pinned in Task 5.
2. **Wide spread pushes the NO side into a friendlier band** → band is taken from `1 − askNO`, not from the YES price.
   Pinned in Task 5.
3. **Bins rebuilt while a signal is open** → the signal's events carry the bins version it was published under;
   a signal whose bin is no longer live disappears (closed event), never re-rated silently. Pinned in Tasks 5 and 8.
4. **Calibration fails, or is slow, during a scan or universe refresh** → the phase-1 path runs first and is byte-for-byte
   what it is today (same tokens, same `getBooks` call, same write); calibration runs after it with what is left of the
   budget, and its failure is logged loudly, reported as `calibration: 'aborted'`, and turns the route 503. Pinned in Task 8.
5. **Event whose tags match two categories** (e.g. "Sports" + "Politics") → deterministic precedence, same answer for
   history and live. Pinned in Task 2.
6. **Tag mapping edited after samples exist** → stored samples keep the old category while live markets use the new one,
   which silently voids the out-of-sample gate. Tags are stored per market; a recategorize pass and a gate check pin it
   (Tasks 6, 9, 11).
7. **Deeper ask levels cross into the next band** → the walk stops at the band edge; a bin's rate is never applied to a
   price outside its band. Pinned in Task 5.

---

### Task 1: Measure the universe route on Vercel (owner gate, no code)

The Vercel CLI is not installed here; the owner reads it from the Vercel dashboard.

- [ ] **Step 1:** Ask the owner for the last 24 h of `/api/universe` and `/api/scan` invocations from Vercel → Project →
  Logs/Observability: duration p50/p95/max and memory max. Record the numbers in the plan's run log (bottom).
- [ ] **Step 2:** Decision rule: if universe p95 > 200 s, scan p95 > 35 s (15 s headroom under the 50 s budget is what
  calibration gets), or memory > 80% of the limit, stop before Task 8 and bring the trade-off back to the owner
  (design §5). Tasks 2–7 do not depend on it and proceed meanwhile.

### Task 2: Calibration config + category mapping

**Files:**
- Create: `core/calibration/config.json`, `core/calibration/category.js`
- Test: `test/calibration-category.test.js`

**Interfaces:**
- Produces: `CONFIG` (default export of config.json, imported `with { type: 'json' }`) with keys
  `startDate, splitDate, minN, historyMinVolume, openMinVolume, minHoursToEnd, z, horizons: [{id:'H1',maxDays:3,anchorDays:2},{id:'H2',minDays:4,maxDays:14,anchorDays:7},{id:'H3',minDays:15,maxDays:60,anchorDays:30}], bands: number[13] (edges), categories: [{id, tags: string[]}] (precedence order), prefilterMargin: 0.01, maxCandidates: 2000, maxLevels: 10`.
- Produces: `categoryOfTags(tags: Array<string|{label?:string,slug?:string}>): { category: string, matched: string|null }`;
  `ownerKnobs(cfg=CONFIG)` → the object hashed into the bins version: `{startDate, splitDate, minN, historyMinVolume, z, horizons, bands, categories}`
  (so a mapping edit changes the version).

- [ ] **Step 1: Collect real tag labels.** Run a read-only probe (scratchpad, not committed) over
  `/events/keyset?closed=true&end_date_min=…` for one month in 2023, 2024, 2025 and 2026 and print the 150 most common
  tag labels. Use them to fill `categories[].tags` (case-insensitive exact label match). Precedence order:
  `sports, crypto, finance_econ, politics, culture_tech`; anything unmatched → `other`.
- [ ] **Step 2: Write failing tests** `categoryOfTags`: `['NBA','Sports'] → sports`; `['Politics','Elections'] → politics`;
  `['Sports','Politics'] → sports` (precedence); `['bitcoin'] → crypto` (case-insensitive); `[] → {category:'other', matched:null}`;
  object tags `[{label:'Crypto'}]` work; `config.bands.length === 13 && bands[0]===0 && bands[12]===1`; config constants
  equal the Global Constraints values exactly (one assertion per constant — this is the owner-knob tripwire);
  `ownerKnobs` changes when a tag is added to a category.
- [ ] **Step 3:** Run `node --test test/calibration-category.test.js` → FAIL (module missing).
- [ ] **Step 4:** Implement `categoryOfTags` in `core/calibration/category.js`.
- [ ] **Step 5:** Run → PASS. Commit `feat(calibration): config + tag→category mapping`.

### Task 3: Stats + sampler (pure)

**Files:**
- Create: `core/calibration/stats.js`, `core/calibration/sample.js`
- Test: `test/calibration-stats.test.js`, `test/calibration-sample.test.js`

**Interfaces:**
- Produces (stats.js): `wilson(k:number, n:number, z=CONFIG.z): {lo:number, hi:number}` (n=0 → throws; result clamped
  to [0,1] — the raw formula gives lo = −2.8e-17 for k=0 and hi = 0.9999999999999999 for k=n);
  `bandOf(p:number): number|null` (index 0–11; p outside [0,1] or non-finite → null);
  `horizonOfDays(days:number): 'H1'|'H2'|'H3'|null` (days<0 or ≥61 → null; fractional days use `Math.floor`).
- Produces (sample.js): `isYesNoExact(outcomes: string|string[]): boolean` (the single predicate, also used live);
  `eligibility(market): string|null` (null = eligible; else one of
  `not_yes_no, not_clean_outcome, no_closed_time, before_start, low_volume, no_tokens, no_end_date`, checked in that order);
  `sampleMarket(market, history:{t:number,p:number}[], {category}): { samples: Sample[], excluded: string|null }` where
  `Sample = { marketId, eventId, horizon, category, band, price, priceT, outcome: 0|1, closedAt, endDate, anchorDate, split:'train'|'test', volume, seriesSha256, seriesFirstT, seriesLastT }`.
  `seriesSha256 = sha256(canonicalJson(history))` — the array exactly as received, order preserved — using
  `canonicalJson` from `core/edges/detect.js`. Empty history → `{samples: [], excluded: 'no_history'}`.
  A point whose `p` is not a finite number in [0,1] is ignored (never coerced).

- [ ] **Step 1: Failing stats tests:** `wilson(0,10)` lo === 0, hi ≈ 0.27754 (±1e-5); `wilson(412,412)` hi === 1, lo ≈ 0.99076;
  `wilson(97,100)` ≈ [0.91548, 0.98975] (±1e-5); `wilson(190,200)` ≈ [0.91042, 0.97262];
  `bandOf(0)=0, bandOf(0.05)=1, bandOf(0.90)=10, bandOf(0.949)=10, bandOf(0.95)=11, bandOf(1)=11, bandOf(1.01)=null`;
  `horizonOfDays(0)='H1', 3.9→'H1', 4→'H2', 14.5→'H2', 15→'H3', 60.9→'H3', 61→null, -0.1→null`.
- [ ] **Step 2: Failing sampler tests** (fixture market `endDate: '2025-03-31T12:00:00Z'`, `closedTime: '2025-03-31 18:00:51+00'`
  — the real gamma format — daily series with one point per date at `00:00:05Z`):
  three samples at anchor dates 03-29 / 03-24 / 03-01 with the series' price on those UTC dates and `priceT` = that point's `t`; early close
  (closedTime 2025-03-20) → only H3 sample (03-01) — H1/H2 anchors are not before the close date; anchor date equal to
  closed date → no sample; missing anchor day → no sample for that horizon (no interpolation);
  two points on the anchor date (00:00:05 and 17:00) → the 00:00:05 one is used; `["Lakers","Celtics"]`
  → `excluded:'not_yes_no'`; `["yes","no"]` and `["No","Yes"]` → `not_yes_no`; `["0.5","0.5"]` → `not_clean_outcome`; closedTime 2022-12-31 → `before_start`;
  volume 9999.99 → `low_volume`; `split` is `train` for closedTime `2025-06-30 23:59:59+00` and `test` for `2025-07-01 00:00:00+00`;
  outcome 1 for `["1","0"]`, 0 for `["0","1"]`; `seriesSha256` stable under key order inside points and different when two points swap.
- [ ] **Step 3:** Run both → FAIL. **Step 4:** Implement. Anchor date = UTC date of `endDate − anchorDays·86400 s`.
  Daily price on a UTC date = the **earliest** point whose `new Date(t*1000)` UTC date equals the anchor date
  (gotcha 12: align by UTC date, not raw `t`).
- [ ] **Step 5:** Run → PASS. Commit `feat(calibration): wilson/band/horizon + no-look-ahead sampler`.

### Task 4: Bins (pure)

**Files:**
- Create: `core/calibration/bins.js`
- Test: `test/calibration-bins.test.js`

**Interfaces:**
- Consumes: `wilson`, `CONFIG`, `ownerKnobs`.
- Produces: `aggregateSamples(samples: Sample[]): Agg[]` where
  `Agg = { category, band, horizon, split, n, k, sumPriceMicros }` (JS twin of the SQL RPC in Task 6; used by dry-run and the
  verify gate). `sumPriceMicros = Σ Math.round(price·1e6)`, an integer: a float sum differs in its last bits between
  Postgres and JS and between row orders, which would make the version hash and the gate comparison flaky.
  `buildBins(aggs: Agg[], cfg=CONFIG): { version: string, bins: Bin[] }` where
  `Bin = { key: 'cat|band|H', category, band, horizon, status: 'live'|'unconfirmed'|'collecting', n, k, rate|null, lo|null, hi|null, meanPrice|null, train:{n,k,rate,lo,hi,meanPrice}, test:{…}, direction: 'under'|'over'|null }`
  (`under` = resolved YES less often than priced; `meanPrice = sumPriceMicros / 1e6 / n`; a half with n = 0 has null stats).
  `n, k` are always the train ∪ test totals; `rate, lo, hi, meanPrice, direction` are non-null only when `live`.
  One Bin for every category × band × horizon (6×12×3 = 216), even empty ones.
  `version = sha256(canonicalJson({aggs sorted by key+split, knobs: ownerKnobs(cfg)})).slice(0,16)`.
  `binKey(category, band, horizon): string`.

- [ ] **Step 1: Failing tests** (mean price .85 in both halves unless stated): 216 bins always; train n=199 → `collecting`
  with `rate:null, lo:null, hi:null`; train 190/200 + test 190/200 → `live`, direction `over`, served n = 400, k = 380,
  `lo/hi = wilson(380,400)`; train 190/200 + test 150/200 (interval [.686,.805], below .85) → `unconfirmed` with null rate;
  train 190/200 + test 170/200 (interval [.794,.893] contains .85) → `unconfirmed`; train n=200, test n=199 → `collecting`;
  version identical for the same aggs in any order, different if one k changes, different if `splitDate` or a category's
  tag list changes; `aggregateSamples` of 3 samples in one bin → n=3, k=Σoutcome, `sumPriceMicros` = Σ round(price·1e6).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
  Commit `feat(calibration): bins with out-of-sample live gate + versioning`.

### Task 5: Signal detection + schema (pure)

**Files:**
- Create: `core/calibration/signal.js`, `core/calibration/signal.schema.json`, `core/calibration/validate.js`
- Test: `test/calibration-signal.test.js`

**Interfaces:**
- Consumes: `normalizeAsks` (`core/edges/book.js`), `canonicalJson` (`core/edges/detect.js`), `bandOf`, `horizonOfDays`,
  `isYesNoExact`, `binKey`, `CONFIG`.
- Produces: `Candidate = { marketId, eventId, question, endDate, category, volume, outcomes: ['Yes','No'], yesToken, noToken, fee: number|null }`
  (`fee` indexes the universe's `feeSchedules`, like a phase-1 leg).
- Produces: `LiveBin = { n, k, rate, lo, hi, meanPrice, direction }` and
  `detectCalibration(candidate, books: Map<string,RawBook>, { liveBins: Record<string,LiveBin>, binsVersion, feeFnOf, feeInfoOf, now }): Signal[]`
  (0, 1 or — never in practice — 2 sides). `Signal = { id, kind:'calibration', marketId, eventId, question, side:'YES'|'NO', token,
  category, band, horizon, binKey, binsVersion, bin: LiveBin, ask, impliedYes, shares, perShareCost, perShareFee, evPerShare,
  netPerShare (= evPerShare, so lib/edges-diff isResized works unchanged), edgeAtBound, daysToEnd, endDate, minOrderShares,
  tradable, reason, feeInfo, booksSha256, booksUsed, computedAt }`.
  `id = sha256('calibration|'+marketId+'|'+side).slice(0,16)`. `ask` = best ask; `impliedYes` = ask (YES) or 1 − ask (NO).
  Band, horizon and bin are derived here from the best ask and `now` — never read from the candidate.
  `feeInfo` = the raw `{feesEnabled, feeSchedule}` used, so a replay needs nothing but the signal.
  `booksUsed = [levelsTouched]` (one ladder, same array-of-ladders shape as an edge), `booksSha256 = sha256(canonicalJson(booksUsed))`.
- **Size walk** (boundRate = lo for YES, 1 − hi for NO; rate′ = rate for YES, 1 − rate for NO; EPS = 1e-9; outputs r6):
  take ask levels ascending, at most `CONFIG.maxLevels`, while **both** hold for level price p:
  `boundRate − p − fee(p) > EPS` and `bandOf(impliedYes(p)) === band of the best ask` (Review Focus 7).
  `shares = Σ size`; `perShareCost = Σ size·p / shares` (VWAP); `perShareFee = Σ size·fee(p) / shares` — fees are summed
  **per level** like `walkBasket`, never `fee(VWAP)` (fee is concave, so that would misstate it);
  `evPerShare = rate′ − perShareCost − perShareFee`; `edgeAtBound = boundRate − perShareCost − perShareFee`.
  With one level these are exactly the design §4.5 formulas. Best ask fails the bound → no signal.
  `reason`: `below_min_order` when `shares < min_order_size` of the book, else null; `tradable = reason === null`.
  (Unknown fee / ineligible / non-live / no-edge / no witness return no signal at all, never a row. Staleness is a
  display-time rule, as in phase 1.)
- Produces: `validateSignal(s): {ok:true}|{ok:false, errors:string[]}` (ajv 2020, same pattern as `core/edges/validate.js`).

- [ ] **Step 1: Failing tests** (fee rate 0.05; `now` = endDate − 7 d → H2; live bins
  A `sports|10|H2` {rate .95, lo .93, hi .966, direction 'over'}, B `sports|11|H2` {rate .955, lo .94, hi .965, direction 'under'},
  C `sports|9|H2` {rate .93, lo .915, hi .945}):
  YES ask .90×100 → one signal, band 10, `evPerShare = .95 − .90 − .0045 = 0.0455`, `edgeAtBound = 0.0255`;
  YES ask .93 → none; levels .90×100, .92×50, .94×10 → shares 150, `perShareCost 0.906667`, `perShareFee 0.004227`,
  `evPerShare 0.039107` (third level fails the bound); band stop: levels .895×100, .905×100 with bin C → shares 100
  (the second level passes C's bound but is in band 10);
  **fee fn null → none** (Review Focus 1); NO side: YES best ask .50, NO best ask .03 → one NO signal, `impliedYes .97`, band 11, bin B,
  `evPerShare = .045 − .03 − .001455 = 0.013545`, `edgeAtBound = 0.003545`, and no YES signal (Review Focus 2);
  bin absent from `liveBins` → none; endDate 23 h away → none even with a live H1 bin for that ask, 25 h away with the same bin → signal (C5); volume 9,999 → none (C6);
  outcomes `["Lakers","Celtics"]` → none; empty asks / book with no asks → none (witness);
  shares < `min_order_size` → `tradable:false, reason:'below_min_order'`; `binsVersion`, `bin` and `feeInfo` copied onto the
  signal (Review Focus 3); `booksSha256` = sha256(canonicalJson(booksUsed)); band and bin always come from the book's
  best ask (a candidate found at gamma ask .88 whose book asks .90 is rated in band 10); every produced signal passes `validateSignal`; a signal with
  `evPerShare` missing fails it.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
  Commit `feat(calibration): witness-backed signal detection + schema`.

### Task 6: Migration 0020 + calibration store

**Files:**
- Create: `supabase/migrations/0020_calibration.sql`, `supabase/migrations/0020_calibration_down.sql`,
  `lib/calibration-store.mjs`, `lib/calibration-store.d.mts`
- Modify: `lib/edges-store.mjs` (extract the generic log writer, no behaviour change)
- Create: `lib/signal-log-store.mjs`
- Test: `test/calibration-store.test.js`, `test/calibration-migration.test.js`; existing `test/edges-store.test.js` must stay green.

**Interfaces:**
- Tables (deny-all RLS, explicit grants, gotcha 1):
  `calibration_markets` — the processed ledger, one row per eligible market whose history was fetched, **including those
  that yielded no sample** (without it a market with zero samples is re-fetched on every run and the header's market
  count is wrong): `(market_id text pk, event_id text, tags jsonb (labels), category text, closed_at timestamptz,
  n_samples int, no_sample_reason text null, series_sha256 text, processed_at timestamptz default now())`;
  `calibration_samples (market_id text, horizon text, event_id text, category text, band int, price numeric, price_t bigint, outcome int,
  closed_at timestamptz, end_date timestamptz, anchor_date date, split text, volume numeric, series_sha256 text,
  series_first_t bigint, series_last_t bigint, sampled_at timestamptz default now(), primary key (market_id, horizon))`;
  `calibration_bins (version text pk, built_at timestamptz, sample_count int, market_count int, watermark timestamptz, config jsonb, bins jsonb)`
  (`watermark` = event `closedTime` up to which history is complete; design §5 "lives with the bins");
  `calibration_current (id text pk, signal jsonb, logged_signal jsonb, first_seen_at, updated_at)`;
  `calibration_events (seq bigserial pk, signal_id text, kind text check in ('opened','resized','closed'), reason text null, at timestamptz,
  signal jsonb, books jsonb, books_sha256 text)` + index `(signal_id, seq)`; `calibration_anchors (signal_id text pk, opened_seq bigint references
  calibration_events(seq), per_share_cost numeric, shares numeric, bins_version text)`.
  Grants to service_role: select/insert/update/delete on markets, samples, bins, current; select/insert on events, anchors.
  REVOKE update/delete/truncate on events + anchors from anon, authenticated, service_role (0019 pattern).
  RPC `calibration_aggregates() returns table(category text, band int, horizon text, split text, n bigint, k bigint, sum_price_micros bigint)`,
  `language sql stable security invoker set search_path = public`,
  = `select …, count(*), sum(outcome), sum(round(price * 1000000))::bigint from calibration_samples group by 1,2,3,4`;
  `revoke execute … from public, anon, authenticated` (Supabase default privileges grant anon/authenticated directly, so
  revoking from `public` alone is not enough), `grant execute … to service_role` (gotcha 2). Ends with `notify pgrst, 'reload schema'`.
- Produces (`signal-log-store.mjs`): `makeSignalLogStore({ client, current:'edges_current', events:'edge_events', anchors:'edge_anchors', idCol:'edge_id', payloadCol:'edge', loggedCol:'logged_edge', label:'edges-store', anchorRow:(ev)=>object, eventExtra?:(kind, payload)=>object })`
  → `{ readCurrent(), writeScan({next, diff}) }` — the existing `edges-store` `readCurrent`/`writeScan` bodies moved
  verbatim with names parametrised: same write order, same chunk sizes, same per-id `limit 1` anchor read, same error
  text (`label` keeps the `edges-store …` prefix the tests match). `edges-store` keeps its exported names and the
  `(args, client = db())` signatures by delegating; `readCurrent` still returns `{edge, logged}` entries.
  **This touches the live, append-only edge log:** the only acceptable diff to `test/edges-store.test.js` is none.
- Produces (`calibration-store.mjs`): `upsertSamples(samples: Sample[])` (chunks of 500, upsert on `market_id,horizon`);
  `recordMarkets(rows)` (chunks of 500, upsert on `market_id`; always called **after** that market's samples landed);
  `filterUnprocessed(marketIds: string[]): Promise<string[]>` (`.in('market_id', …)` in chunks of 200 — never one
  unbounded read of a 150k-row table);
  `readAggregates(): Promise<Agg[]>` (RPC; ≤ 432 rows; coerces n/k/sum to numbers);
  `countSamples()`, `countMarketsWithSamples()` (`count:'exact', head:true`);
  `writeBins({version, bins, sampleCount, marketCount, watermark, config})` (upsert on `version` that refreshes `built_at`
  and `watermark` — an ignored duplicate would leave an older row looking newest — then re-read the latest row and throw
  unless it is this version, gotcha 7);
  `readLatestBins(): Promise<{version, bins: Map<string,Bin>, builtAt, watermark, sampleCount, marketCount}|null>` (order built_at desc limit 1);
  `readBins(version)` (the gate and the market page read the version a signal was published under);
  `readCalCurrent()`, `writeCalScan({next, diff, closeReasons})` from `makeSignalLogStore` with calibration table names (`readCalCurrent`
  returns the same `{edge, logged}` entry shape so `diffEdges` works unchanged),
  `anchorRow = ev => ({ per_share_cost: ev.signal.perShareCost, shares: ev.signal.shares, bins_version: ev.signal.binsVersion })`
  and `eventExtra` writing `reason` on closed events from `closeReasons: Map<id,'bin_not_live'|'no_longer_qualifies'>` (design §5).

- [ ] **Step 1: Failing tests:** migration text test (mirrors `edges-append-only-migration.test.js`): all six tables,
  `enable row level security` ×6, revoke update/delete/truncate on events+anchors, `grant usage, select on sequence
  calibration_events_seq_seq`, RPC revoke from public+anon+authenticated and grant to service_role, `notify pgrst`; down file drops all in
  reverse order. Store tests with a fake client (pattern of `test/edges-store.test.js`): samples chunked at 500;
  `filterUnprocessed` of 450 ids makes 3 `.in()` calls and returns only ids with no ledger row; `writeBins` throws when the
  re-read shows another version, and re-writing an older version makes it the latest again; calibration `writeScan` writes
  anchor rows with `bins_version` and a closed event with `reason: 'bin_not_live'`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Extract `makeSignalLogStore`, implement store + SQL.
- [ ] **Step 4:** `npm test` (full: edges-store tests must still pass **unmodified**) → PASS; `npx tsc --noEmit` → 0.
- [ ] **Step 5:** Commit `feat(calibration): migration 0020 + store (shared signal-log writer)`.
- [ ] **Step 6 (owner):** owner applies 0020 to **dev** in the SQL editor; verify with a real service-role insert/select
  on `calibration_samples`, a call of `calibration_aggregates`, and a denied delete on `calibration_events` (42501).
  Then run one local dev scan through the refactored store and `node scripts/gates/verify-edges.mjs` (dev) → PASS, as the
  live proof that the extraction changed nothing. Prod waits until Task 11.

### Task 7: Ingest — keep single-market events, tags, volume; resolved-market walk + price history

**Files:**
- Modify: `lib/ingest/poller.mjs`, `lib/ingest/poller.d.mts`
- Test: `test/ingest-poller.test.js` (extend)

**Interfaces:**
- `UniverseEvent` gains `tags: string[]` (labels only — gamma tags are 8-field objects) and `markets.length ≥ 1` (was ≥ 2).
  `UniverseMarket` gains `volumeNum?: number, bestAsk?: number, bestBid?: number` (add to `MARKET_KEYS`).
  **Memory:** an event with a single open market keeps only what calibration reads (`id, question, endDate, outcomes,
  clobTokenIds, feesEnabled, feeSchedule, volumeNum, bestAsk, bestBid, active, closed, acceptingOrders`) — no
  `description`/`resolutionSource`/`groupItemTitle`, which are the bulk of the payload and only the structure classifier needs them.
  `classifyEventStructure` already returns null for < 2 Yes/No markets (`core/edges/structure.js`), so phase-1 structures are unchanged.
- New `walkResolvedMarkets({ source: 'closedEvents'|'openEvents', endDateMin?, endDateMax?, closedSince?, onEvent })`:
  streams, never accumulates raw pages. `closedEvents` → `/events/keyset?closed=true&limit=100` with either the
  `end_date_min/max` window (backfill) or `order=closedTime&ascending=false`, stopping at the first event whose
  `closedTime < closedSince` (daily refresh). `openEvents` → the open walk, keeping only markets with `closed === true`
  (resolved legs of still-open events; probe: 64 of 100 open events have some). Same paging guards as `listUniverse`.
  `onEvent(ClosedEvent)`; `ClosedEvent = { id, closedTime|null, tags: string[], markets: ClosedMarket[] }`,
  `ClosedMarket = { id, question, outcomes, outcomePrices, closedTime, endDate, volumeNum, clobTokenIds }`.
  Returns `{ events, markets, pages }`.
- New `getPriceHistory(tokenId: string): Promise<{t:number,p:number}[]>` (`/prices-history?market=…&fidelity=1440&interval=max`;
  non-2xx or no `history` array → throws; the array is returned exactly as received).
- New `getMarketContext(marketId): Promise<{ market, eventId, tags: string[] }|null>` for the market page:
  `/markets?id=<id>` (list form — it carries `events[0].id`; `/markets/{id}` does not) then `/events/{eventId}` for tags.

- [ ] **Step 1: Failing tests:** a single-market open event is now returned with `tags` and without `description` — this
  **reverses** the existing assertion in "listUniverse filters single-open-leg events…"; change that one assertion and say
  so in the commit; a two-market event is returned with every field it has today plus `tags`; `classifyEventStructure`
  over the whole fixture universe gives the same structures before and after (deepEqual against the current output);
  `walkResolvedMarkets` — window mode passes `closed=true` + both bounds and follows the cursor; closedTime mode sends
  `order=closedTime&ascending=false` and stops at `closedSince`; `openEvents` mode yields only closed legs;
  `getPriceHistory` builds the exact URL and throws on 500; `getMarketContext` makes the two calls and returns null on an empty list.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** full `npm test` → PASS, tsc 0.
- [ ] **Step 5:** Measure locally (dev env, read-only): one `listUniverse()` before and after this change — duration, event
  count, single-market event count, peak `process.memoryUsage().rss`. Record in the run log; if rss grows > 50% or the
  walk > 20% slower, stop and bring it to the owner with the Task 1 numbers (design §5 "runtime first").
- [ ] **Step 6:** Commit `feat(ingest): single-market events + tags; resolved-market walk and price history`.

### Task 8: Universe candidates + scan integration

**Files:**
- Create: `core/calibration/candidates.js`
- Modify: `lib/universe-run.mjs`, `lib/universe-codec.mjs` (adds optional `cal`), `lib/edges-store.mjs` (`readUniverse` passes
  `cal` through, including the in-memory cache), `lib/scan-run.mjs`, `app/api/universe/route.ts`, `app/api/scan/route.ts`
- Test: `test/calibration-candidates.test.js`, extend `test/universe-run.test.js`, `test/universe-codec.test.js`,
  `test/universe-store.test.js`, `test/scan-run.test.js`

**Interfaces:**
- `findCandidates(events: UniverseEvent[], bins: Map<string,Bin>, { now, feeFnOfMarket:(market)=>FeeFn|null, feeIndexOf:(market)=>number|null, cfg=CONFIG }): { candidates: Candidate[], dropped: number, considered: number }` —
  applies open-market eligibility (`isYesNoExact`, ≥ 24 h, volume ≥ 10k, known fee, category via `categoryOfTags(event.tags)`),
  then the prefilter on gamma quotes: YES side if `lo − bestAsk − fee(bestAsk) > −prefilterMargin` in the live bin of `bestAsk`;
  NO side if `(1 − hi) − (1 − bestBid) − fee(1 − bestBid) > −prefilterMargin` in the live bin of `bestBid`. A missing quote
  skips that side. Gamma prices choose books only; they never appear in a signal. If more than `cfg.maxCandidates` pass,
  keep the largest prefilter edges and return `dropped` (logged loudly, in the summary) — an unbounded list would add
  thousands of tokens to a one-minute scan.
- Universe payload gains optional `cal: { binsVersion, liveBins: Record<binKey, LiveBin>, candidates: Candidate[] }` holding
  **every** live bin (≤ 216). The scan therefore reads no bins table and can never pair candidates with bins of another
  version. Codec: `encodeUniverse` without `cal` produces the same version as today (pin it); a stored phase-1 payload
  decodes with `cal: null`.
- `runUniverseRefresh` deps gain optional `store.readLatestBins`. Phase-1 work is unchanged and done first; the fee-index
  loop is extended to cover candidate tokens. Calibration is wrapped: dep absent → no `cal`; bins null → `cal: null`, log
  `[universe] no bins`; any throw (including a missing table before 0020 is applied) → `cal: null`, loud log,
  `calibration: 'aborted'` in the summary — the universe is still written. Summary gains `calCandidates, calDropped, calibration`.
- `runScan` deps gain optional `store.readCalCurrent`, `store.writeCalScan` and optional `detectCalibration`, `validateSignal`.
  The edge path (tokens, the single edge `getBooks`, detect, write) is not touched. **After** the edge write, in its own
  try block: fetch books for candidate tokens not already fetched (second `getBooks`), detect, validate, diff, write.
  Summary `calibration` is one of `'off'` (deps absent / `CALIBRATION_SCAN` not `on`), `'no_bins'` (`cal` null),
  `'skipped_budget'` (less than 15 s of budget left before the fetch, or budget exceeded before the write — nothing
  written, like edges: a partial `calibration_current` would emit false `closed` events), `'aborted'` (+ `calReason`), `'complete'`.
  Diff = `diffEdges(prev, next)` plus: an id whose logged `binsVersion` differs from the new one is forced into `resized`,
  so the log always shows which bins rated a signal (Review Focus 3). `closeReasons`: closed id whose `binKey` is not in
  `liveBins` → `bin_not_live`, else `no_longer_qualifies`. Summary gains `calCandidates, calSignals, calOpened, calResized, calClosed`.
- Routes: both pass the calibration store functions only when `process.env.CALIBRATION_SCAN === 'on'` (kill switch: prod can
  ship dark and be turned off without a deploy). `/api/scan` answers 503 when `calibration === 'aborted'` even though
  edges completed (fail loud, D20); `'no_bins'`, `'off'` and `'skipped_budget'` stay 200.

- [ ] **Step 1: Failing tests:** candidates — ineligible markets excluded (C5, C6, named outcomes, unknown fee), multi-tag
  precedence (Review Focus 5), prefilter margin boundary on both sides, missing `bestBid` skips NO only, cap keeps the
  top `maxCandidates` and reports `dropped`; universe-run — existing tests green unmodified, candidates + all live bins
  stored, bins missing → `cal: null` and still complete, `readLatestBins` throwing → universe written with
  `calibration:'aborted'`; codec — round-trip with `cal`, no-`cal` version equals today's, legacy payload → `cal: null`;
  `readUniverse` returns `cal` on both a cold read and a cache hit; scan-run — existing tests green unmodified; edge
  `getBooks` receives exactly the structure tokens; candidate tokens fetched in a second call, minus those already
  fetched; `detectCalibration` throwing or the second `getBooks` rejecting → edges written, `calibration:'aborted'`;
  budget nearly spent → `'skipped_budget'`, no calibration write; bin gone from `liveBins` between scans → open signal in
  `diff.closed` with `bin_not_live`; `binsVersion` change with unchanged books → `resized`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; wire the routes (store functions from `lib/calibration-store.mjs`).
- [ ] **Step 4:** full `npm test`, tsc 0, `rm -rf .next && npx next build` clean.
- [ ] **Step 5:** Commit `feat(calibration): candidates in universe, signals in the minute scan`.

### Task 9: Backfill script + daily refresh route

**Files:**
- Create: `lib/calibration-refresh-run.mjs`, `scripts/ops/calibration-backfill.mjs`, `scripts/dry/calibration-candidates-dry.mjs`,
  `app/api/calibration-refresh/route.ts`
- Modify: `vercel.json` (cron `{ "path": "/api/calibration-refresh", "schedule": "30 3 * * *" }`),
  `lib/cron-route-status.mjs` (`isNonSessionApiPath` exact match for `/api/calibration-refresh`, gotcha 9),
  `.gitignore` (`.calibration-dry/`)
- Test: `test/calibration-refresh-run.test.js`, extend `test/cron-route-status.test.js` (or the existing middleware-path test)

**Interfaces:**
- `runCalibrationRefresh(deps, { walks: WalkSpec[], budgetMs, concurrency=8, dryRun=false, watermark?: string, clock })`:
  deps = `{ ingest: { walkResolvedMarkets, getPriceHistory }, store: { filterUnprocessed, upsertSamples, recordMarkets, readAggregates, countSamples, countMarketsWithSamples, writeBins }, log }`.
  For each walk: stream events → category from event tags → `eligibility` (ineligible markets are only counted; they cost
  no history call and are not stored) → dedupe ids within the run → `filterUnprocessed` → `getPriceHistory` with bounded
  concurrency, oldest event `closedTime` first → `sampleMarket` → per batch `upsertSamples` then `recordMarkets` (ledger
  last, so a crash re-does a market instead of losing it; a market with no sample is still recorded with its reason) →
  when the walks finish (or budget hit: stop fetching, keep what was written) rebuild bins from `readAggregates()` →
  `buildBins` → `writeBins`. Returns `{ status: 'complete'|'partial'|'aborted', events, markets, eligible, alreadyProcessed, fetched, sampled, samples, fromOpenEvents, excluded: {reason:count}, unmappedTags: {label:count} (top 30), binsVersion, live, unconfirmed, collecting, watermark, ms }`.
  Per-market history failure → counted in `excluded.history_error`, **not** recorded in the ledger (retried next run),
  never aborts on its own; but `history_error` > 5% of ≥ 50 fetches → `aborted`, bins not rebuilt (a rate-limited run
  must not look complete). Watermark written with the bins: `complete` → the run's start time; `partial` → the
  `closedTime` of the last event fully processed in order; never moved backwards.
  `dryRun` → no store writes; samples and processed ids go to a local file; bins built with `aggregateSamples` over it.
- Route: daily, `maxDuration = 300`, budget 270 s. Walks: `closedEvents` with `closedSince = stored watermark − 1 h`
  (event `closedTime`, so a market is found whenever its event closes, however old its `endDate` — an `end_date` window
  would silently miss late resolutions), then `openEvents` (resolved legs of open events). No stored bins/watermark →
  `aborted: 'no_watermark'` (the operator backfill comes first). CRON_SECRET bearer, 503 on aborted.
- Script: `node scripts/ops/calibration-backfill.mjs [--prod] [--from 2023-01] [--to 2026-12] [--apply] [--from-file <jsonl>] [--recategorize]`;
  default is a dry run. Windows by event `end_date`: with no `--from/--to` the list is one open-start window
  (`end_date_max` = 2022-12-31; late resolutions — eligibility still requires `closedTime ≥ startDate`), one window per
  month from 2023-01 to the current month, and one open-end window (`end_date_min` = next month; events that closed
  early) — then one `openEvents` pass. Window bounds are inclusive on both sides, so a boundary event can appear twice:
  the run-level id dedupe and the ledger make that harmless; counts are of distinct market ids.
  Resume: `--apply` needs no state file (the ledger skips processed markets); a dry run appends to
  `.calibration-dry/<target>.jsonl` (gitignored) and resumes from it. `--apply --from-file` writes exactly the reviewed
  dry-run samples instead of re-fetching 150k histories (dry = applied; also how dev and prod get the same data).
  `--recategorize`: recompute `category` of every ledger row and sample from the stored `tags` under the current config,
  dry by default, then rebuild bins (Review Focus 6). Prints the summary per window and a final bins table
  (live/unconfirmed/collecting per category, n per bin). `--prod` uses `scripts/operator-env.mjs`; without `--apply` it never writes.
  On a complete `--apply` the watermark is the script's start time.
- `scripts/dry/calibration-candidates-dry.mjs [--prod]` (read-only, design §7 "dry candidate pass"): walk the live universe,
  read latest bins, `findCandidates`, fetch their books, `detectCalibration`; print events, eligible markets, candidates
  (and dropped), book tokens, signals by category/side, tradable vs `below_min_order`, the EV distribution, wall time of
  the book fetch, and **how many signals sit on the side opposite their bin's `direction`** (open question 1). Writes nothing.

- [ ] **Step 1: Failing tests (fake deps):** already-processed ids skipped (no history call); a market with zero samples is
  recorded and not fetched on the next run; history error counted, not recorded, run continues; 10 errors in 100 →
  `aborted`, `writeBins` not called; budget exceeded → `partial`, written samples kept, bins rebuilt, watermark = last
  in-order event; ledger written after samples; the same market from two walks fetched once; dry run calls no store
  writer; unmapped tags counted; `no_watermark` abort; middleware path test for `/api/calibration-refresh`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** `npm test`, tsc 0, clean build.
- [ ] **Step 5:** Commit `feat(calibration): history backfill script + daily refresh cron`.
- [ ] **Step 6 (live dry run, design §7):** on dev env run `node scripts/ops/calibration-backfill.mjs --from 2025-10 --to 2025-10`
  (dry). Show the owner: markets walked, eligible, exclusions by reason, unmapped tags, samples, bins preview. Fix the
  tag mapping (Task 2 config) if `other` is large. Then a full-range dry run (hours, run in background, resumable) and
  review with the owner: eligible count vs the design's 100–200k estimate, samples per horizon, `no_history` and
  `history_error` rates, resolved legs found in open events, and the live-bin count. Record results in the run log.
- [ ] **Step 7 (dry candidate pass, design §7):** dev `--apply --from-file` of the reviewed dry run, then
  `node scripts/dry/calibration-candidates-dry.mjs`. Review with the owner **before Task 10**: candidates, extra book tokens
  and fetch time against the Task 1 headroom, and how many rows the list would show. Record in the run log.

### Task 10: Screener Calibration tab + market page

**Files:**
- Create: `lib/calibration-format.mjs` (client-safe), `lib/calibration-read.mjs` (`server-only`),
  `app/(app)/screener/calibration/page.tsx`, `app/(app)/calibration/[marketId]/page.tsx`,
  `components/screener/CalibrationTable.tsx`, `components/screener/CalibrationPanel.tsx`
- Modify: `app/(app)/screener/page.tsx` (tab links "Contradictions | Calibration"), `app/globals.css` (reuse `scr-*` classes)
- Test: `test/calibration-format.test.js`

**Interfaces:**
- `toCalRow(signal, nowMs): { id, marketId, eventId, question, side, ask, rate, lo, hi, n, evPerShare, shares, sizeUsd, daysToEnd, ageSec, stale, tradable, reason, category }`
  (`rate/lo/hi` are the side's view: NO rows show `1 − rate` and `[1 − hi, 1 − lo]`; `sizeUsd = shares · perShareCost`;
  `stale` via `isStale` from `lib/screener-format.mjs`, and `tradable` is false when stale — design §4.5);
  `filterCalRows(rows, { category, side, minEvCents, minSizeUsd, withinDays, includeUntradable })`; `sortCalRows` (EV/share desc, then id);
  `eventCounts(rows): Map<eventId, number>` (rows sharing an event are marked, design §4.5 concentration note);
  `calHeader({ binsVersion, marketCount, splitDate })` → `'CALIBRATION · statistical, not guaranteed · bins v… · N resolved markets · split 2025-07-01'`;
  `panelModel({ bin, yesAsk, noAsk, onList })` — for `collecting`/`unconfirmed` only status and n.
- `readCalibrationScreener(filters)` (paged read of `calibration_current` + latest bins meta, `staleBanner` reused);
  `readCalibrationMarket(marketId)` → `{ market, category, band, horizon, bin: Bin|null, binsMeta, current: Signal[], events }`,
  or null (404) only when gamma does not know the market. It works for **any** open Yes/No market, on the list or not
  (design §1, §6): `getMarketContext` → `categoryOfTags` → books via `createPoller().getBooks` (display only, labelled
  with its fetch time, never written; no book or no ask → "no executable ask", never a number) → band from each side's
  ask → bin from the latest bins. No horizon (past end or > 60 d) or a non-Yes/No market → the panel says so, no bin.
- Method note: a static section on the calibration tab (anchor `#method`) stating the Global Constraints in plain words;
  every row and the panel link to it (design §6).

- [ ] **Step 1: Failing tests:** header text exact; rows sorted by EV desc; NO row shows the mirrored rate and interval;
  `below_min_order` hidden unless `includeUntradable`; a 4-minute-old signal is `stale` and not tradable;
  `collecting`/`unconfirmed` panel model shows status + n and `rate === null`; two rows of one event get count 2.
- [ ] **Step 2:** FAIL. **Step 3:** Implement pages/components in LEDGER style (D23; mono data, 0 radius, no blue on data).
- [ ] **Step 4:** `npm test`, tsc 0, `rm -rf .next && npx next build`, `npx next start -p <fresh port>` with dev env,
  Playwright: `/screener/calibration` renders the header and table (or the empty state), a row links to
  `/calibration/[marketId]`, the page of a market that is **not** on the list renders its bin status, panel shows the
  label, 0 console errors. Screenshot to `docs/screenshots/`.
- [ ] **Step 5:** Commit `feat(calibration): screener tab + market calibration page`.

### Task 11: Verify gate, methodology bump, prod rollout

**Files:**
- Create: `lib/verify-calibration-checks.mjs`, `scripts/gates/verify-calibration.mjs`
- Modify: `core/methodology.json` (1.14.0 → 1.15.0, `calibration` section listing the owner knobs), `CONTEXT.md`
  (via the `wrap-up` skill at the end, not by hand)
- Test: `test/verify-calibration-checks.test.js`

**Interfaces:**
- Checks (exit 0/1/2 per D19, prod read-only by structure via `resolveTarget` like `verify-edges.mjs`):
  latest bins version == `buildBins(readAggregates()).version`; RPC aggregates == `aggregateSamples` over all samples read
  paged with `order(market_id, horizon)` (exact integer equality; `count:'exact'` == paged total == stored `sample_count`);
  every sample's market has a ledger row and its `category` == `categoryOfTags(ledger.tags)` under the current config;
  the stored universe decodes and its `cal.binsVersion` is a stored bins version whose live keys equal `cal.liveBins`;
  every `calibration_current` signal validates, re-hashes its books, and replays to the same
  `shares/perShareCost/perShareFee/evPerShare/edgeAtBound` from its own `booksUsed` + `bin` + `feeInfo`
  (`minOrderShares` is taken from the signal — the phase-1 debt of unhashed `min_order_size` is not fixed here);
  no signal on a bin that is not live in `readBins(signal.binsVersion)`; every opened id has an earliest-seq anchor
  with `bins_version`; on prod with `CALIBRATION_SCAN` on, the newest calibration event or signal `computedAt` is recent
  or the list is legitimately empty (note, not fail, when nothing can be told); delete on `calibration_events` denied
  (dev only — prod skips write probes); `--crosscheck`: every market id that is both a leg of a prod RESOLVED record
  and Yes/No is fetched from gamma and run through `sampleMarket`; its `outcome` must equal the settled value in our
  stored record (D7). Any disagreement → FAIL; legs not comparable are counted; zero compared → exit 2 (not run).
- [ ] **Step 1:** Failing tests for each pure check (pattern of `test/verify-edges-checks.test.js`). **Step 2:** FAIL.
- [ ] **Step 3:** Implement; bump methodology. **Step 4:** full gates: `npm test`, tsc 0, clean build,
  `node scripts/gates/verify-calibration.mjs` on dev → PASS after the dev backfill (Task 9 Step 7) + one universe + one scan run
  with `CALIBRATION_SCAN=on`; `node scripts/gates/verify-edges.mjs` on dev still PASS.
- [ ] **Step 5:** Commit `feat(calibration): verify gate + methodology 1.15.0`.
- [ ] **Step 6 (owner, prod):** owner applies 0020 to prod and it is verified there too (gotcha 1: service-role select on
  all six tables + the RPC); prod backfill dry-run → show output → owner names the action → `--apply --from-file`;
  PR via `gh` only with the owner's OK (D25), deployed with `CALIBRATION_SCAN` unset; owner sets it to `on`; after the next
  universe + scan: `/api/universe` and `/api/scan` duration and memory from Vercel recorded next to the Task 1 numbers
  (scan p95 > 45 s or any edge-scan abort → set the flag off and return to the owner);
  `node scripts/gates/verify-calibration.mjs --prod` PASS and `node scripts/gates/verify-edges.mjs --prod` still PASS.

## Open questions for the owner

1. **Signal rule vs. 10-point bands (changes the signal rule — your call).** The rule compares a bin-wide rate with one
   market's ask. Inside a wide band that mostly measures where the ask sits in the band, not the bin's bias. Example: a
   live bin 80–90 with mean price .87 and rate .84 [.82–.86] says YES is *over*priced there, yet a market asking .805
   passes the YES test (.82 − .805 − fee > 0). The plan builds the rule as approved and stores `bin.meanPrice` and
   `direction` on every signal; the dry candidate pass (Task 9 Step 7) counts signals that contradict their bin's
   direction. Options if that count is material: (a) allow YES only in `over` bins and NO only in `under` bins;
   (b) also cap the edge at the bin's measured bias (`rate − meanPrice`); (c) leave as is. Recommendation: (a), decided
   after seeing the count.
   **Decided 2026-12-07 (owner): (a)** after the count came back 2 of 2 (design C8).
2. **Resolved legs of still-open events.** Design §4.1 names closed events as the source. Most open events hold already
   resolved legs (64 of 100 probed), including the design's own Netherlands example; they would be missing until the
   event closes. The plan includes them through a second walk, counted separately (`fromOpenEvents`). Say no and the
   walk is dropped.
3. **Volume floor asymmetry (no change proposed).** History uses a market's *final* volume ≥ $10k; a live market needs
   $10k *so far*. Some history samples were therefore taken while the market was still thin. The dry run can report how
   many if you want it measured.
4. **Design text to tidy.** §7 and §10 still mention a `feeType` → category table; §4.3 says `feeType` is not used. The
   plan follows §4.3.

## Run log

(filled during execution: Task 1 Vercel numbers, Task 7 local walk timing/memory, Task 9 dry-run counts, gate results)

- **Task 1 (measured 2026-12-06, Vercel Observability, production, last 12 h, phase-1 code):**
  `/api/universe` 48 invocations, duration avg/P75/P95 59 s / 59 s / 59 s (budget 280 s), memory avg 1.11 GB of
  2.05 GB (54%; peak not shown), CPU throttle P75 26.9%, 0% errors/timeouts. `/api/scan` 721 invocations, duration
  avg/P75/P95 15 s / 15 s / 16 s (budget 50 s), memory avg 825 MB of 2.05 GB, CPU throttle P75 13.4%, 0% errors.
  Decision rule (universe P95 > 200 s, scan P95 > 35 s, memory > 80%): **all pass**. Headroom for calibration in the
  scan ≈ 34 s. Memory figure is an average: re-check the peak after the calibration deploy (Task 11 step 6).
- **Task 7 step 5 (2026-12-02, local, home machine, read-only):** `listUniverse()` old vs new poller, 5 runs.
  Structures identical every run (4,725; same signature hash `56932e864a8e`). Events 8,318 → 16,820 (8,502 single-market,
  slim). Kept JSON 340 → 350 MB (+3%). Walk 11.6–14.0 s both (one old run 64.7 s = network). Peak RSS is GC noise over the
  ~1.3 GB raw walk: old 848 / 1,675 MB, new 1,379 / 1,223 / 1,204 MB — no consistent increase, under the 50% stop line.
  Vercel memory still unmeasured (Task 1).
- **Task 9 step 6 — Oct-2025 dry run (2026-12-02, local, read-only, no DB):** complete after two fixes it exposed
  (gamma closed-events page 154 answers 500 at limit=100 every time but 200 at limit=20 → shrink-page fallback;
  bounded retry on 5xx/429). Window: 15,382 events / 28,407 markets; 5,193 eligible; ~6,480 samples (≈1.25 per
  market: most short-lived markets close before the H2/H3 anchors); history errors 0. Bins: 216 collecting (expected:
  one month is all test-half). Exclusions (resumed part): not_yes_no 17,657, low_volume 5,511, no_anchor_price 63,
  no_end_date 34, not_clean_outcome 12. Unmapped tags: Weather/Recurring/city tags (→ other, by design).
- **Finding for the owner:** named-outcome binaries (e.g. `["India","Lanka"]`, tennis/UFC matchups) are **32%** of
  ≥ $10k markets in that window (825 of 2,569 in the first ~2,400 events), not the 1–2% the design §4.1 assumed from
  a small sample. Excluding them (my call) drops most head-to-head sports. Needs an owner decision before the full
  backfill. **Decided 2026-12-02 (owner): keep excluded for now** (design C7).
- **Dev rollout (2026-12-06):** owner applied 0020 to dev. Verified with the service role: 6 tables readable, RPC ok,
  sample write/read ok, delete on `calibration_events` denied (42501). ⚠ The delete probe used a REAL inserted row
  (`signal_id='__probe__'`, kind opened, seq 1) which append-only keeps forever: owner to remove it in the SQL editor
  (`delete from public.calibration_events where signal_id = '__probe__';`). Future probes must target a row that does
  not exist. Oct-2025 dry run applied (`--apply --from-file`): 6,480 samples / 5,193 ledger rows; bins
  `eab97b0a9d287b6f` from the SQL RPC == the dry run's JS version (aggregates agree exactly); no watermark (sub-range).
  Local `next start` against dev with `CALIBRATION_SCAN=on`: `/api/universe` complete 67.0 s (16,888 events, 4,355
  structures, calibration complete, 0 candidates — no live bins); `/api/scan` 200 in 21.3 s (15 edges, 12 opened /
  1 resized / 19 closed, calibration complete). `verify-edges` (dev) **PASS** (15 edges, 37 anchors) — live proof the
  shared log writer changed nothing for edges. `verify-calibration` (dev): every check passes except the probe row.
- **Prod rollout so far (2026-12-07):** probe row removed on dev (1 row). 0020 applied to prod via the SQL editor (typed
  text verified byte-identical to the comment-stripped file, sha256 `f2c3efb0…`), verified read-only: 6 tables, RLS on,
  0 policies, no anon/authenticated access, service_role full on 4 tables and select+insert only on events/anchors,
  RPC executable by service_role only. PR #20 merged (`132bb77`), CI green, deployed dark; `verify-edges --prod` PASS
  after deploy (15 edges, 970 anchors).
- **UI check on prod (2026-12-07, owner's session, 1440×900, built-in browser):** `/screener/calibration` renders the
  tabs, label, filters, "Collecting history" empty state and method note; `/calibration/665374` renders live asks
  (display-only), bands, "no bin"; an unknown id → 404; 0 console errors on every page.
- **Full-history dry run (2026-12-07, local, read-only, no DB):** started 02:16:36 UTC, `status: complete`,
  history errors 0 (`.calibration-dry/full.jsonl`, 852 batches). 171,638 markets in the ledger, 114,324 with samples;
  exclusions no_anchor_price 52,950, no_history 4,364 (earlier filters — not Yes/No, low volume — never reach the
  ledger). Ledger by category: sports 60,697 · crypto 32,455 · other 30,861 · politics 27,602 · culture_tech 10,430 ·
  finance_econ 9,593. 191,975 samples: H1 101,907 · H2 66,702 · H3 23,366 (test 169,142 / train 22,833).
  Bins `a7a12d1aa3198346`: **2 live** — `sports|0|H1` n=4,336 rate .028 [.023, .033] vs mean price .019 **over**;
  `crypto|0|H2` n=1,785 rate .003 [.001, .007] vs .011 **under**. Unconfirmed: sports 9, politics 8, finance_econ 2,
  culture_tech 2, crypto 1, other 0. Everything else collecting.
- **Dev apply (2026-12-07):** `--apply --from-file .calibration-dry/full.jsonl` in 79 s: 191,975 samples / 114,324
  markets, bins `a7a12d1aa3198346` from the SQL RPC == the dry run's JS version, watermark `2026-12-07T02:16:36.583Z`.
- **Prod apply: NOT RUN** — the session's permission classifier blocked the prod write; waits for the owner to run it
  or allow it (`node scripts/ops/calibration-backfill.mjs --prod --apply --from-file .calibration-dry/full.jsonl`).
- **Dry candidate pass (2026-12-07, live gamma + CLOB, bins from the dry file — same version as prod will get, no DB):**
  16,638 events, 2,973 considered, 4 candidates, 8 book tokens fetched in 170 ms (walk 18 s, already part of the
  universe run). 2 signals, both tradable, both sports|0|H1 NO at ask .96, EV 1.0¢/share. **Both (2 of 2) sit on the
  side opposite their bin's direction** (NO in an `over` bin): the bin says longshot YES resolves *more* often than
  priced, yet the rule buys NO because these asks sit above the bin's upper bound within band 0. Open question 1 is
  therefore material; with guard (a) the current signal count is 0.
- **Direction guard (a) built (2026-12-07, owner's decision):** `sideAgreesWithBin` in `core/calibration/signal.js`,
  applied in `detectCalibration`, the `findCandidates` prefilter (no books fetched for a side that can't signal) and
  `checkSignal` in the verify gate. Tests 887/887 pass, tsc clean. Re-run of the dry candidate pass with the guard:
  2,973 considered, **0 candidates, 0 book tokens, 0 signals**, 0 opposite. With today's 2 live bins calibration would
  show nothing until a market prices on the measured side of a live bin.
- **Prod apply (2026-12-07, owner allowed it):** `--prod --apply --from-file .calibration-dry/full.jsonl` → bins
  `a7a12d1aa3198346` (same as dev), 191,975 samples / 114,324 markets, watermark `2026-12-07T02:16:36.583Z`.
  `verify-calibration --prod` **PASS**: 2 live of 216 bins, 432 aggregate rows match 191,975 samples, 171,638 ledger
  rows, 0 signals (flag off). Guard PR #24 merged (`9779979`) and deployed; `verify-edges --prod` PASS (20 edges,
  999 anchors). Next: `CALIBRATION_SCAN=on` for Production (owner OK), then both gates + `/api/universe` memory peak.
- **Flag on in prod (2026-12-07, owner OK):** `CALIBRATION_SCAN=on` (Config type, Production only) added in Vercel,
  production redeployed (~07:47 UTC, owner entered the 2FA code). First universe with the flag: 08:00 UTC.
  Gates at 08:03 UTC: `verify-calibration --prod` **PASS** (universe `cal`: 0 candidates on bins `a7a12d1a`, 0
  signals — expected with the direction guard and today's 2 live bins); `verify-edges --prod` **PASS** (22 edges,
  1,003 anchors). Vercel Observability, production, last 15 min: `/api/universe` 1 run, 50 s, memory 985 MB of
  2.05 GB (P95 = avg, single run; 48%), 0 errors; `/api/scan` 15 runs, P95 13 s, memory 778 MB, 0 errors/timeouts.
  Rollback rule (scan P95 > 45 s or any edge-scan abort): **not triggered**. Flag stays on. Re-read universe memory
  over a full day once calibration has candidates (only one sample so far).
- **24 h re-read (2026-12-08 ~15:50 UTC, Vercel Observability, production, last 24 h, owner's session):**
  `/api/scan` ~1.4K invocations, duration avg/P75/P95 15 s / 15 s / **18 s** (baseline 13 s; budget 50 s), memory avg
  802 MB of 2.05 GB, CPU throttle P75 9.9%, errors 0%, **timeouts 0.2% (~3 runs)**. `/api/universe` 97 invocations,
  duration avg/P75/P95 1 m / 1 m / 1 m (Vercel rounds; recent logged runs 48 s and 73 s vs 50 s baseline), memory
  avg/P75/P95 **1.13 GB** of 2.05 GB (55%; baseline 985 MB single run; peak not shown), CPU throttle P75 31%, errors 0%,
  **timeouts 1% (1 run)**. A 5XX spike ~8–9 h before the read matches those platform timeouts (killed runs log no
  summary, so the cause isn't visible in runtime logs). Runtime-log search over the day for `aborted` / `partial` /
  `503`: **none**; sampled scan summaries all `status: complete, calibration: complete` (12 candidates, 10 signals).
  Daily cron `/api/calibration-refresh` (03:30 UTC 2026-12-08): `status: complete` in 96 s (→ 200 per the route),
  231 fetched / 42 new samples, 0 history errors, 192,017 stored, bins `c9fcc2b0ba7b596e`, 2 live, watermark
  `2026-12-08T03:30:48.239Z`; route error rate 0%. Gates: `verify-calibration --prod` **PASS** (10 signals, 192,017
  samples, bins `c9fcc2b0`); `verify-edges --prod` **PASS** (18 edges, 1,203 anchors, universe `cdb0239b`).
  Rollback rule (scan P95 > 45 s or any edge-scan abort): **not triggered**. Flag stays on. Watch: the scan/universe
  timeouts and universe memory (+15% vs the single-run baseline).
