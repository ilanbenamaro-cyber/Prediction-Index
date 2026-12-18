# Time-CDF (deadline_cdf) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve proven deadline ladders as a new market kind `deadline_cdf` with an implied timing curve on `/markets?m=`.

**Architecture:** Pure timing math in `core/timing/` (leg dates, ladder proof, curve). A new builder
`core/deadline-cdf.js` makes the record; the router tries the proof before every other multi-leg shape; the
proof is sticky (stored in the record's `derived.timing.basis`, read back from the prior record). One new
page view. Nothing in the edge screener changes.

**Tech Stack:** Node ESM, `node --test`, ajv (2020), Next.js 15 App Router + TS, Supabase.

**Spec:** `notes/2026-12-time-cdf-design-active.md` (read it first; this plan argues from it).

## Global Constraints

- `schema_version` 2.1.0 → **2.2.0** (`core/snapshot.js` `SCHEMA_VERSION`); methodology 1.14.0 → **1.15.0**
  (`core/methodology.json`, both `version` fields, plus a changelog entry naming `deadline_cdf`).
- `raw_inputs` shape and `hashRawInputs` recipe unchanged (D2). SpaceX parity 4/4 must pass after every task.
- New `derived` fields omit-when-absent (D15). Per-leg price only via the existing `priceLeg` chain (D4–D6).
- Leg date = question date at **11:59 PM ET**; month-only → last day of month; year-only → Dec 31; "before X" →
  11:59 PM ET the day before X; gamma `endDate` more than **2 days** away → leg excluded (reason `end_date_mismatch`).
- Order break threshold **0.005** (0.5 pp) on raw probabilities of adjacent curve legs.
- Curve legs = the **largest group** whose every pair passes `deadlinePairVerified` both ways, ≥ 2 legs; ties →
  most total volume, then earliest min creation time. Others listed as `not_comparable` with reason `created_apart`.
- Median: first window where adjusted F ≥ **0.50**; else `beyond_last: true`. No interpolation, no extrapolation.
- Watchlist/velocity number = adjusted F at the last curve date.
- UI: D31 look (Inter + IBM Plex Mono, cards); the curve uses the neutral data colour, never green/amber/red.
- Work in a worktree (`git worktree add .worktrees/time-cdf -b feat/time-cdf`; symlink `node_modules`, copy
  `.env.local`). Commit per task. Never push without the owner's OK. Migrations are applied by the owner by hand.

## Review Focus

1. **Polymarket edits a leg after the proof** (endDate moved, rules text changed): the live re-proof must drop the
   board back to its old route loudly (`[timing-proof] cleared`), never keep serving a stale curve.
2. **A leg is added to the event after the proof**: it joins only if it verifies against every stored curve leg;
   otherwise it appears as `not_comparable`. The curve never shrinks because a new leg arrived.
3. **Every live leg has closed but none resolved** (pending): legs priced by last trade with a side (D6); a leg
   with no witnessed price is skipped and its windows merge with the neighbour's; with < 2 priced legs the
   record has raw legs and no `windows`.
4. **A market cached as categorical `nested_deadline` that now proves**: next compute writes a `deadline_cdf`
   record; the history headline series continues (F(last) adjusted ≈ the old raw headline) with no gap row.
5. **A middle leg has no witnessed price** while its neighbours do: windows span the gap (from the previous priced
   date to the next), labelled with both dates; the missing leg shows "no price".

Each line has a named test in the owning task (Tasks 1, 2, 3, 5, 6).

---

### Task 1: Leg dates

**Files:**
- Create: `core/timing/legs.js`
- Test: `test/timing-legs.test.js`

**Interfaces:**
- Produces: `legDeadline(question: string, endDate: string|null) → { iso: string, ms: number } | { excluded: 'unparsed'|'end_date_mismatch' }`.
  `iso` = `YYYY-MM-DD` of the ET calendar day; `ms` = that day 23:59 America/New_York as UTC ms.

- [ ] **Step 1: Write failing tests** (`test/timing-legs.test.js`)
  - `'by March 31, 2027?'` + endDate `2027-04-01T03:59:00Z` → `{ iso: '2027-03-31' }`, `ms === Date.parse('2027-04-01T03:59:00Z')` (EDT).
  - `'by January 31, 2027?'` → `ms === Date.parse('2027-02-01T04:59:00Z')` (EST).
  - `'by March 2027?'` → `iso '2027-03-31'`; `'by 2027?'` / `'by end of 2027?'` → `'2027-12-31'`.
  - `'before July 1, 2027?'` → `iso '2027-06-30'`.
  - endDate 3 days off → `{ excluded: 'end_date_mismatch' }`; endDate null → accepted (no cross-check).
  - Abbreviated month `'by Mar 31, 2027?'` → `{ excluded: 'unparsed' }` (known gap, safe).
- [ ] **Step 2:** `node --test test/timing-legs.test.js` → FAIL (module missing).
- [ ] **Step 3:** Implement `legDeadline` in `core/timing/legs.js`. Reuse `parseByDeadline` (core/categorical.js) only
  to find the date token; compute the real calendar date yourself (its key uses day 28 for month-only). ET offset
  via `Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })`.
- [ ] **Step 4:** test → PASS; `npm test` → all pass (parity 4/4).
- [ ] **Step 5:** Commit `feat(timing): leg deadline dates (ET end of day, month/year ends, endDate cross-check)`.

### Task 2: Ladder proof (largest verified group, sticky)

**Files:**
- Create: `core/timing/proof.js`
- Test: `test/timing-proof.test.js` (fixtures: live gamma wording only, copied from today's universe — at least one
  window-form board with a leg created > 10 min apart, one by-form board, one rejected board)

**Interfaces:**
- Consumes: `classifyEventStructure` (core/edges/structure.js), `deadlinePairVerified` (core/edges/detect.js), `legDeadline` (Task 1).
- Produces:
  - `proveLadder(event, now: number) → Proof | null`
  - `reproveLadder(event, prior: Proof, now: number) → { proof: Proof } | { cleared: string }`
  - `type Proof = { rules_form: 'window'|'by', proven_at: string, curve_legs: string[] /* gamma market ids, deadline order */, not_comparable: { id: string, reason: 'created_apart'|'end_date_mismatch'|'unparsed' }[] }`

- [ ] **Step 1: Failing tests**
  - rejected-rules board → `proveLadder` null.
  - window board, legs A,B,C created together + D created 2 h later → `curve_legs` = [A,B,C], `not_comparable` = [{D,'created_apart'}].
  - two equal-size groups → the one with more volume; equal volume → earlier creation.
  - only 1 leg verifies with any other → null.
  - **Review Focus 1:** `reproveLadder` where a still-live curve leg's description now fails the rules → `{ cleared }` containing the leg id; where a live leg's endDate moved > 2 days → `{ cleared }`.
  - **Review Focus 2:** event gains leg E that verifies with all curve legs → E added in deadline order; gains F that doesn't → F in `not_comparable`, curve unchanged.
  - closed curve legs (absent from `classifyEventStructure` output because not accepting orders) stay in `curve_legs` on reprove.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Implement. Group search: for each seed leg, greedily add legs that verify both ways with every member; keep the best group by (size, volume, earliest creation). Reprove checks only legs still live; closed legs are kept as proven.
- [ ] **Step 4:** run → PASS; `npm test` all pass.
- [ ] **Step 5:** Commit `feat(timing): ladder proof — largest verified group, sticky reprove`.

### Task 3: The curve

**Files:**
- Create: `core/timing/curve.js`
- Test: `test/timing-curve.test.js`

**Interfaces:**
- Consumes: `pava(values, weights)` (core/stats.js), `legDeadline` (Task 1).
- Produces: `buildTiming(legs: CurveLeg[], fetchedAtMs: number) → Timing` where
  `CurveLeg = { id, label, deadline: {iso, ms}, raw: number|null, bid: number|null, ask: number|null, volume: number|null, midpoint_source, settled: 'yes'|'no'|null }` and
  `Timing = { legs: TimingLeg[], windows?: Window[], median?: { window_index } | { beyond_last: true }, band?: { low_index, high_index }, order_breaks?: { earlier, later, gap }[], happened?: { by: iso } }`;
  `TimingLeg` adds `adjusted_probability`; `Window = { from: iso|null, to: iso|null, probability }` (`from` null = now, `to` null = "after last date or never").

- [ ] **Step 1: Failing tests**
  - raw [0.08, 0.21, 0.38, 0.55] → windows probabilities [0.08, 0.13, 0.17, 0.17, 0.45], sum === 1 within 1e-9, median `{ window_index: 3 }`.
  - raw [0.1, 0.2, 0.3] → `median: { beyond_last: true }`.
  - raw [0.30, 0.25] (inversion 5 pp) → PAVA pools to 0.275 each (equal weights); `order_breaks` [{ gap: 0.05 }]; inversion of 0.3 pp → no `order_breaks` key.
  - bids/asks present → `band` from the bid curve and the ask curve; any leg missing a bid or ask → no `band` key.
  - **Review Focus 3/5:** middle leg raw null → skipped, window spans prev→next date; < 2 priced legs → no `windows`, no `median`.
  - leg settled 'yes' → `happened: { by }` = earliest such leg's date; no `windows`.
  - first window starts at the latest settled-'no' leg date when one exists (else `from: null`).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Implement as a pure function; weights = volume, 1 when null/0.
- [ ] **Step 4:** run → PASS; `npm test` all pass.
- [ ] **Step 5:** Commit `feat(timing): cumulative curve, windows, median band, order breaks`.

### Task 4: Record builder, schema, versions

**Files:**
- Create: `core/deadline-cdf.js`
- Modify: `docs/api/v1/schema.json` (new `if kind const deadline_cdf` branch; add `deadline_cdf` to the non-ladder `not enum`), `core/validate.js` (`NON_LADDER` gains `deadline_cdf`; invariant: windows sum to 1 ± 1e-9, adjusted non-decreasing), `core/snapshot.js` (`SCHEMA_VERSION = '2.2.0'`), `core/methodology.json` (1.15.0 + entry)
- Test: `test/deadline-cdf-record.test.js`

**Interfaces:**
- Consumes: `buildTiming` (Task 3), `scoreCategoricalConfidence`, `buildFreshness` (as categorical uses them).
- Produces: `buildDeadlineCdfRecord(live, methodologyVersion, config, lifecycle, proof: Proof) → record` with
  `derived = { kind: 'deadline_cdf', ...Timing, not_comparable?, timing: { basis: { ...proof, legs_priced, legs_total } }, total_volume, confidence, narrative, freshness, liquidity? }`.
  `live` is the `fetchCategoricalSnapshot` shape restricted to curve legs plus `not_comparable` legs' labels.

- [ ] **Step 1: Failing tests:** record passes `validateRecord`; `schema_version '2.2.0'`; a record with windows summing 0.98 fails validation; narrative for median window reads `Markets put the median between <from> and <to>.` and for beyond_last `Markets price less than 50% by <last date>.`; `not_comparable` key absent when empty.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `npm test` (parity 4/4, every existing shape fixture unchanged) + `npx tsc --noEmit` → PASS.
- [ ] **Step 5:** Commit `feat(deadline-cdf): record builder + schema branch (schema 2.2.0, methodology 1.15.0)`.

### Task 5: Routing and compute

**Files:**
- Modify: `core/fetch.js` (add `fetchEvent(slug)` returning the gamma event; `marketShapeFromEvent(event, priorProof, now) → { shape, proof? }` that tries the proof FIRST, then falls back to `marketShapeFromMarkets(event.markets)`; keep `classifyMarketShape`/`marketShapeFromMarkets` signatures for existing callers), `lib/compute.mjs` (`computeMarketRecord` uses `fetchEvent` + `marketShapeFromEvent` with `prior?.snapshot?.derived?.timing?.basis`; new `computeDeadlineCdfRecord({ id, prior, event, proof })`; `buildMinimalResolvedRecord` gains `'deadline_cdf'` → `buildMinimalDeadlineCdf`), `lib/cache.mjs` (kind passes through)
- Create: `supabase/migrations/0022_deadline_cdf_kind.sql` + `_down.sql` (`markets_kind_check` adds `'deadline_cdf'`; down restores the 0007 list)
- Test: `test/deadline-cdf-routing.test.js`

**Interfaces:**
- Consumes: `proveLadder`, `reproveLadder` (Task 2), `buildDeadlineCdfRecord` (Task 4), `fetchCategoricalSnapshot`.
- Produces: `marketShapeFromEvent` as above; `computeDeadlineCdfRecord` returns `{ record, lifecycle, config, writeReplace }` like its siblings.

- [ ] **Step 1: Failing tests:** proven ladder → `deadline_cdf` before survival (a bare "hit $150k by" board); unproven "by" board → the same shape `marketShapeFromMarkets` gives today; `reproveLadder` `cleared` → old route + one `[timing-proof] cleared` warn; **Review Focus 4:** prior categorical `nested_deadline` record + now-proven event → `deadline_cdf`; RESOLVED with no prior → `buildMinimalDeadlineCdf` returns a valid record with `happened` when a leg settled yes.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement; write the migration files (do not apply). **Step 4:** `npm test` + `tsc` → PASS.
- [ ] **Step 5:** Commit `feat(deadline-cdf): route proven ladders first; sticky proof from prior; migration 0022 (unapplied)`.
- [ ] **Step 6:** Stop and ask the owner to apply 0022 to dev (then prod at merge time); verify after apply: `select pg_get_constraintdef(oid) from pg_constraint where conname='markets_kind_check'` lists `deadline_cdf`.

### Task 6: History and watchlist headline

**Files:**
- Modify: `lib/market-history.mjs` (`buildHistoryRow`: for `deadline_cdf`, `dominant_outcome` = last curve leg label, `dominant_prob` = its `adjusted_probability`; `headlineValue` treats `deadline_cdf` like `categorical`), `lib/market-scan.mjs` (same headline), `core/validate.js` history-entry check if it rejects the new kind
- Test: `test/deadline-cdf-history.test.js`

- [ ] **Step 1: Failing tests:** history row for a `deadline_cdf` record has `dominant_prob` = adjusted F(last); `headlineValue({ kind: 'deadline_cdf', dominant_prob: 0.55 }) === 0.55`; **Review Focus 4:** a categorical-nested row then a deadline_cdf row for the same market give a continuous velocity series (`linregSlope` over both).
- [ ] **Step 2–4:** FAIL → implement → `npm test` PASS. **Step 5:** Commit `feat(deadline-cdf): history headline = chance by last date`.

### Task 7: Page

**Files:**
- Create: `components/zones/DeadlineCdfDetailView.tsx`
- Modify: `components/zones/MarketDetailView.tsx` (switch on `derived.kind === 'deadline_cdf'`), `components/zones/market-record.ts` (types), `app/(app)/how-it-works/` (one "Timing" entry), server-side lookup of a current screener edge for the event (`edges_current` where `edge->>eventId` = event id, family `deadline`) passed to the view for order-break links

- [ ] **Step 1:** Build the view per the design's sketch: per-date bars with 30d change, "Chance per window" row, median line with range, not-comparable list, order-break notice linking `/edge/<id>` (plain text when no edge), history "collecting" state (D16), trust bar as other views.
- [ ] **Step 2:** `rm -rf .next && npx next build` → success; `npx tsc --noEmit` → 0 errors.
- [ ] **Step 3:** Visual check on a local `next start` (fresh port, owner signs in): one proven ladder at 1440×900 and 375×812, 0 console errors, no horizontal overflow; reset viewport.
- [ ] **Step 4:** Commit `feat(deadline-cdf): timing view on the market page`.

### Task 8: Live dry run

**Files:**
- Create: `scripts/dry/time-cdf-dry.mjs` (read-only, no env, no DB)

- [ ] **Step 1:** Walk the live universe; for each event with ≥ 2 legs print counts: proven boards, curve legs / all legs, boards whose shape differs from `marketShapeFromMarkets` today (list every one with old → new), and 10 sample records (title, curve legs with raw/adjusted, windows, median, order breaks) for by-eye reading.
- [ ] **Step 2:** Run it. Pass = every shape change is old ∈ {categorical, survival, unsupported, directional_touch} → `deadline_cdf` and its board is in the proof set; proven count within ±10% of 242 (the 2026-12-17 count) or explained. Paste the summary into this plan's run log.
- [ ] **Step 3:** Commit `chore(deadline-cdf): live dry run script + run log`.

### Task 9: Gates, docs, PR

- [ ] **Step 1:** `npm test` (parity 4/4), `npx tsc --noEmit`, clean build, `node scripts/gates/verify-plausibility.mjs` on dev (exit codes as D19), `node scripts/gates/verify-edges.mjs` on dev (unchanged).
- [ ] **Step 2:** CONTEXT.md: decision D37 (this design), stack line, gotchas if any, known debt (abbreviated months, threshold-nested, phase 2 calibration).
- [ ] **Step 3:** Ask the owner before push/PR; after merge, owner applies 0022 to prod; check one proven ladder on prod.

## Run log

### Task 8: live dry run (2026-12-17, `node scripts/dry/time-cdf-dry.mjs`, 42 s, read-only)

Universe: 15,578 slim events from listUniverse; 6,766 with >= 2 open legs. Pre-filter (slim edge family `deadline`, or old
shape categorical/survival/unsupported/directional_touch with "by"/"before" in a question) kept 992 candidates; skipped
8,812 single-open-leg events (cannot prove: < 2 live legs), 5,659 multi-leg events with no deadline signal, 115 whose slim
shape is binary/bucket_pmf (not a changeable old shape). All 992 candidates were re-fetched as FULL gamma events (closed
legs included), sequentially in 4 workers with a User-Agent; 0 fetch failures. Every count below covers the 992 candidates only.

- Proven boards: **242** (target 242 from the slim-feed edge classifier: 0.0% difference). The match is exact because the
  proof still gates on the same edge classifier (`family === 'deadline'`, rulesWindow); full events with closed legs did not
  add or remove a board at this snapshot.
- Curve legs 688 of 723 proven-board legs; 35 legs listed `not_comparable` (created_apart / end_date_mismatch).
- Shape changes (new router vs `marketShapeFromMarkets` on the same full event): 242, all old -> `deadline_cdf`:
  233 categorical, 9 survival; 0 unsupported, 0 directional_touch, 0 other. 0 boards changed shape outside the proof set;
  0 proof-set boards not routed to `deadline_cdf`. Violations: **0**. PASS.
- 10 sample records priced live through the compute path (deadlineCdfMetaFromEvent -> fetchDeadlineCdfSnapshot ->
  buildDeadlineCdfRecord), 0 failures. Read by eye: curve legs are date-ordered, adjusted F is monotone (the Ronaldo board
  shows order breaks of 0.03/0.03/0.005 pooled to 0.609 adjusted), median window or `beyond_last` present, windows = legs + 1.
- Caveat: boards in the 5,659 + 115 skipped events are assumed unchanged (they have no deadline-family classification on the
  slim feed, and the proof requires that classification); not individually fetched.


### Release gates (2026-12-17)
- Migration 0022 applied on dev by Claude in the SQL editor at the owner's request; check query returns
  `CHECK ((kind = ANY (ARRAY['threshold_ladder', 'binary', 'directional_touch', 'categorical', 'deadline_cdf'])))`.
- Visual check on a local `next start` (port 3471), board `will-qfex-launch-a-token-by` (kind deadline_cdf, 5/5 dates):
  1440×900 and 375×812, 0 console errors, no horizontal overflow (scrollWidth = clientWidth). The narrow title column
  on phones is the shared `detail-head` layout of every detail view (pre-existing, not this branch).
- Order-break edge lookup: the `edge->>family` + `edge->>eventSlug` PostgREST filter returns the expected rows on dev
  (dev has no deadline edge with a slug, so a threshold board was used to prove the filter).
- Dev gates: `verify-edges` fails only on stale universe/edges (dev has no cron); `verify-plausibility` output identical
  to the base branch.
- Still open: 0022 on PROD before the deploy; one proven ladder checked on prod after deploy.
