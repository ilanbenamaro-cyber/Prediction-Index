# Edge Screener Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A minute-by-minute scan of Polymarket's multi-market events that finds structural contradictions (deadline-nested, threshold-nested, exclusive NO-basket), prices them at executable asks with depth and fees, and shows them on a screener page with a per-edge detail page.

**Architecture:** Pure edge logic lives in `core/edges/` (no I/O). Market data enters through one interface, `lib/ingest/` (a poller now, a streaming worker later). A bearer-authed `/api/scan` cron runs `lib/scan-run.mjs`, which writes the current edge set plus an append-only event log to Supabase. The UI reads those tables.

**Tech Stack:** Next.js 15 App Router + TypeScript, Node ESM (`.js`/`.mjs`), `node --test`, ajv 2020, Supabase (Postgres + RLS), Vercel cron.

**Spec:** `notes/2026-12-edge-screener-design-active.md` (approved 2026-12-01). Read it first, and also read `CONTEXT.md` (D1–D26, Hard rules, Gotchas).

## Global Constraints

- Never fabricate: an edge needs a real ask with real depth on **every** leg it buys (witness rule, extends D5). Midpoints and last-trade prices are never used for edges.
- Same-rules guard: all legs are in the same event, have an equal `resolutionSource`, and have `description` text that is identical once the leg's own date/threshold token is masked.
- The exclusive family uses the `negRisk` event flag only (never the price sum), and phase 1 ships the **buy-every-NO** side only.
- Guaranteed payout per share: deadline/threshold pairs = 1; exclusive NO-basket over n legs = n − 1.
- Fees come from the API per market and are never assumed to be zero; if the fee is unknown, the edge is `tradable:false` with reason `fee_unknown`.
- Edge events: `opened`, `closed`, and `resized` only when size moves ≥ 25% or net edge moves ≥ 0.5¢. `opened`/`closed` store the raw walked book levels + their sha256.
- Scoring anchor (phase 3) = the first `opened` event's price and size; store it, never overwrite it.
- Scan scope = active events with ≥ 2 markets. Single-market events are out by design.
- **Two-speed scan (owner's choice, 2026-12-01, after the spike):** a universe cron (`/api/universe`, every 15 min) walks gamma, classifies structures and stores them; the edge cron (`/api/scan`, every minute) fetches books only for tokens on stored structures. The edge cron refuses to run on a universe older than 45 min.
- The screener lives on its own route; the home page (`/`, watchlist + detail) is unchanged.
- Untouched: `core/snapshot.js`, `core/categorical.js` `assessExclusivity` (D13 branch order), the SpaceX parity fixture (D2), `/api/snapshot`'s cron schedule.
- Every task ends green on `npm test` + `npx tsc --noEmit`. UI tasks add a Playwright check with 0 console errors.
- Migrations: explicit `service_role` grants on table + sequence inside the migration (gotcha 1); dev first, prod only after owner OK (hard rule).
- Work on branch `feat/edge-screener-p1`; commit per task; no push or PR without owner OK.

## Review Focus

1. **A scan that times out or hits a fetch error halfway** must not replace `edges_current` with a partial set: that would write false `closed` events and corrupt the track record. → test in Task 6.
2. **Yearless deadlines** ("by June" with no year) mixed with dated legs can sort into the wrong order and produce a fake contradiction. → the classifier drops yearless deadline boards; test in Task 1.
3. **A leg that has stopped trading** (closed, `acceptingOrders:false`, or already resolved) inside an otherwise active event must not be paired. → test in Task 1.
4. **Two legs sharing the same deadline or threshold** must not form a pair. → test in Task 1.
5. **A book whose best ask is ≥ 1 or ≤ 0, or whose asks are unsorted** must not be trusted as written. → normalize/reject in Task 2 with a test.

---

### Task 0: Feasibility spike (throwaway) + findings for owner

**Files:**
- Create: `scripts/spike-edge-feasibility.mjs` (read-only; deleted or kept as an operator tool after review)
- Create: `notes/2026-12-edge-spike-findings-review.md`

This task produces measurements, not product code. **Gate:** the owner reads the findings before Task 4 starts. Tasks 1–3 are pure and may proceed in parallel.

- [ ] **Step 1: Write the spike script.** It prints JSON measurements for each question below. It sends a User-Agent (gotcha 14), makes no writes, and needs no env.
  1. Gamma: page through active, non-closed events; count events with ≥ 2 markets and their total token count; record the paging params that work and the wall time.
  2. Which fields exist on events/markets: `negRisk`, `resolutionSource`, `description`, `acceptingOrders`, `closed`, any fee field (`feesEnabled`, `fee_rate_bps`, `makerBaseFee`/`takerBaseFee` or similar). Report presence counts.
  3. CLOB: is there a batched order-book endpoint (e.g. `POST /books`)? Measure the time to fetch the books for every token from (1) at the largest batch size that works; record any rate-limit headers or 429s.
  4. Where is the per-market taker fee? Confirm with one market that has fees and one without.
  5. `negRisk` semantics: from Polymarket docs, confirm whether it guarantees "at most one YES resolves", and whether placeholder/"Other" legs appear.
  6. Same-rules guard yield: apply the masking rule to each candidate deadline/threshold board and report what share pass.
  7. Vercel (Context7 / docs): does the Pro plan allow `* * * * *` crons, and what is the max `maxDuration`?
- [ ] **Step 2: Run it.** `node scripts/spike-edge-feasibility.mjs > /tmp/spike.json` (any temp path). Expected: it exits 0 and prints all 7 sections, with no section marked `unknown`; if a section is `unknown`, say why in the findings.
- [ ] **Step 3: Write the findings** in `notes/2026-12-edge-spike-findings-review.md`: one short paragraph per question with the measured numbers, and then a verdict: **fits in ~1 minute: yes/no**. If no, list the trade-off for the owner (scan less often vs build the streaming worker now) and STOP; do not choose.
- [ ] **Step 4: Fill in the poller spec.** Write the exact endpoints, paging params, batch size and fee field into the Task 4 section of this plan (replacing the bracketed placeholders there).
- [ ] **Step 5: Commit** `git add scripts/spike-edge-feasibility.mjs notes/2026-12-edge-spike-findings-review.md notes/2026-12-edge-screener-phase1-plan-review.md && git commit -m "spike(edges): feasibility measurements for phase 1"`

---

### Task 1: Text-only structure classifier + same-rules guard

**Files:**
- Create: `core/edges/structure.js`
- Test: `test/edges-structure.test.js`

**Interfaces:**
- Consumes: `parseByDeadline(question)` from `core/categorical.js`; `parseBucketLeg(question)` from `core/bucket.js` (single-bound form: "above/at least $X" → `{lo:X, hi:Infinity}`, "below/under $X" → `{lo:0|-Infinity, hi:X}`).
- Produces:
  - `classifyEventStructure(event) → Structure | null`, where `event = { id, slug, title, negRisk, markets: [{ id, question, description, resolutionSource, active, closed, acceptingOrders, endDate, clobTokenIds, outcomes }] }` (the gamma shape after `parseClobTokenIds`).
  - `Structure = { family: 'deadline'|'threshold'|'exclusive', eventId, legs: Leg[], direction?: 'above'|'below' }`.
  - `Leg = { marketId, question, key: number, yesToken: string, noToken: string, endDate: string|null }`, sorted by `key` ascending (for `exclusive`, `key` = index).
  - `sameRules(markets, family) → boolean` (exported for tests).

- [ ] **Step 1: Write the failing tests.** Build events with a small `ev(markets, extra)` helper. The tests and their assertions:
  - `deadline board → family 'deadline', legs sorted by deadline`: three "X by March 31, 2026 / June 30, 2026 / Dec 31, 2026?" legs, sharing description "…resolves YES if X happens by {date}…" with the dates differing → `family === 'deadline'`, `legs.map(l=>l.key)` strictly ascending.
  - `contradicting prices do not change the verdict`: the classifier takes no prices; the same event object yields the same result (the regression for the `assessExclusivity` gap).
  - `threshold board above → family 'threshold', direction 'above'`: "Will BTC be above $100,000 / $110,000 / $120,000 on Dec 31?" → `direction === 'above'`, keys `[100000,110000,120000]`.
  - `threshold board below → direction 'below'`.
  - `negRisk event without a parseable ladder → 'exclusive'`; the same event with `negRisk:false` → `null`.
  - `yearless deadline mixed with dated → null` (Review Focus 2).
  - `a leg with closed:true or acceptingOrders:false is dropped; fewer than 2 remaining legs → null` (Review Focus 3).
  - `duplicate deadline keys → null` (Review Focus 4).
  - `differing resolutionSource → null`; `descriptions that differ beyond the masked token → null`.
  - `leg without clobTokenIds is dropped` (gotcha 4).
- [ ] **Step 2: Run** `node --test test/edges-structure.test.js` → FAIL (module not found).
- [ ] **Step 3: Implement `core/edges/structure.js`.** Order: drop inactive/closed/non-accepting/tokenless legs → if < 2 legs return null → pick the family: deadline (every leg parses with `parseByDeadline`, none yearless, keys distinct) → threshold (every leg parses a single bound with the same direction and unit, keys distinct) → exclusive (`negRisk === true`) → else null → then apply `sameRules(markets, family)`; if it fails return null. `sameRules(markets, family)`: every leg has an equal `resolutionSource`; for `deadline`/`threshold` the `description` texts must also be identical once every date-like and money/percent token is replaced with `§`. For `exclusive` the descriptions name different outcomes by design, so only `resolutionSource` equality is checked (negRisk already asserts one shared resolution). For `exclusive`, placeholder legs are dropped with the existing `isPlaceholderLeg` from `core/categorical.js` (e.g. "Person AC"; 15,232 live per the spike); closed legs are already dropped. A NO-basket over any subset of open named legs still pays ≥ n − 1 under at-most-one, so mixed closed/open events stay eligible. Add tests: `placeholder legs are excluded from an exclusive structure`; `negRisk event with some closed legs → exclusive over the open named legs only`.
- [ ] **Step 4: Run** `node --test test/edges-structure.test.js` → PASS; `npm test` → all green.
- [ ] **Step 5: Commit** `git commit -m "feat(edges): text-only structure classifier + same-rules guard"`

---

### Task 2: Book normalization + pair/basket walking

**Files:**
- Create: `core/edges/book.js`
- Test: `test/edges-book.test.js`

**Interfaces:**
- Produces:
  - `normalizeAsks(book) → Level[] | null`, where `book = { asks: [{price: string|number, size: string|number}] }` and `Level = { price: number, size: number }`, sorted ascending by price. Returns `null` (no witness) when asks are empty, or when every level is invalid (price ≤ 0 or ≥ 1, size ≤ 0, non-finite).
  - `walkBasket(ladders: Level[][], payout: number, feeOfs: Array<(price:number)=>number>, maxLevels = 10) → Walk | null`, where `feeOfs[i]` is leg i's per-share fee function and `Walk = { shares, cost, fees, gross, net, perShareCost, levelsUsed: Level[][] }` (`cost` excludes fees; `gross = shares × payout − cost`; `net = gross − fees`). It buys one share of every leg per unit, takes the minimum remaining size at each leg's current level, and stops when the marginal per-share `payout − Σ(price_i + feeOfs[i](price_i))` ≤ 0, `maxLevels` steps are used, or a ladder is exhausted. **The first step is always taken when its pre-fee margin `payout − Σprice_i` > 0**, even if fees make it ≤ 0, so the caller can report `net_not_positive`. Returns `null` if any ladder is `null` or the first step's pre-fee margin ≤ 0.

- [ ] **Step 1: Write the failing tests.**
  - `empty asks → null`; `asks with price 1.0 and 0 only → null`; `unsorted asks → sorted ascending` (Review Focus 5).
  - `two-leg pair, payout 1`: ladders `[[{0.40,100},{0.45,50}], [{0.55,80}]]`, zero fee → walks 80 shares at 0.95 (the next level 0.45+0.55 = 1.00 has no edge) → `shares 80`, `perShareCost 0.95`, `gross ≈ 4.00`, `net ≈ 4.00`.
  - `fees can remove the edge`: same ladders, each `feeOfs[i] = p => 0.03` → the first step is taken (pre-fee 0.95 < 1) and the walk stops there: `shares 80`, `gross ≈ 4.00`, `fees ≈ 4.80`, `net ≈ −0.80`.
  - `NO basket of 3 legs, payout 2`: ladders each `[{0.60,10}]` → cost 1.80 per unit, `gross ≈ 2.0` for 10 shares.
  - `a null ladder → null`.
- [ ] **Step 2: Run** `node --test test/edges-book.test.js` → FAIL.
- [ ] **Step 3: Implement** per the signatures. Use integer-cent-safe arithmetic only for display; keep raw floats in values, rounded to 1e-6.
- [ ] **Step 4: Run** → PASS; `npm test` green.
- [ ] **Step 5: Commit** `git commit -m "feat(edges): witness-checked ask ladders + basket walk"`

---

### Task 3: Edge detection, record schema, validation, id + hash

**Files:**
- Create: `core/edges/detect.js`, `core/edges/edge.schema.json`, `core/edges/validate.js`
- Test: `test/edges-detect.test.js`

**Interfaces:**
- Consumes: `Structure`/`Leg` (Task 1), `normalizeAsks`, `walkBasket` (Task 2).
- Produces:
  - `detectEdges(structure, books, { feeFnOf, now }) → Edge[]`, where `books: Map<tokenId, {asks}>` and `feeFnOf(tokenId) → ((price:number)=>number) | null` returns the per-share fee function for that token, or null when the fee is unknown. (The fee formula itself is filled in by Task 4 from the spike; core never hardcodes it.) When unknown, the walk uses a zero fee for that leg and the edge is marked `fee_unknown`.
  - `canonicalJson(value) → string` (sorted keys, no whitespace), exported; `booksSha256` hashes `canonicalJson(booksUsed)`. Task 8's in-browser recompute imports this same function.
  - `Edge = { id, family, eventId, legs: [{ marketId, token, side: 'YES'|'NO', question }], payout, shares, perShareCost, gross, net, netPerShare, annualized: number|null, daysToResolution: number|null, tradable: boolean, reason: string|null, booksSha256, booksUsed, computedAt }`.
  - `validateEdge(edge) → { ok: true } | { ok: false, errors }` (ajv 2020, same pattern as `core/validate.js`).
  - `edgeId(family, eventId, legs) → string`: the first 16 hex chars of sha256(`family|eventId|` + legs sorted by token as `token:side`, joined by `,`).
- Rules:
  - deadline: for every pair i < j, buy YES on leg j + NO on leg i, payout 1.
  - threshold `above`: for every pair low < high, buy YES on low + NO on high; `below`: YES on high + NO on low. Payout 1.
  - exclusive: buy NO on every leg **that has a NO-side ask witness** (legs with no asks are left out, never estimated); with k such legs (k ≥ 2, else no edge) the payout is k − 1. A NO-basket over any subset of legs pays ≥ k − 1 under at-most-one, and adding a leg adds 1 to the payout for less than 1 in cost, so using every witnessed leg is optimal. Test: `exclusive basket skips a leg with empty NO asks and uses payout k − 1`.
  - `tradable = net > 0 && every fee known`; `reason` ∈ `'fee_unknown' | 'net_not_positive' | null`.
  - `daysToResolution` = days from `now` to the latest leg `endDate`, else null; `annualized = netPerShare / perShareCost × 365 / daysToResolution` when days ≥ 1, else null.
  - `booksUsed` = the walk's `booksTouched` (Task 2: per leg, the contiguous prefix of the normalized ladder the walk consumed from, with full book sizes; legs in edge order). `booksSha256` = sha256 of `canonicalJson(booksUsed)`. Replaying `walkBasket(booksUsed, payout, feeOfs, walk.maxLevels)` reproduces the edge.
  - Only edges whose walk returned non-null and `gross > 0` are returned.

- [ ] **Step 1: Write the failing tests.**
  - `deadline contradiction is found`: legs Mar/Jun; Mar **NO**-token best ask 0.42, Jun YES-token best ask 0.45, sizes 100, fee 0 → one edge, legs `[{Jun,YES},{Mar,NO}]`, `perShareCost 0.87`, `netPerShare 0.13`, `tradable true`.
  - `consistent board yields no edge`: Mar NO 0.60 + Jun YES 0.55 = 1.15 → `[]`.
  - `fee unknown → tradable false, reason 'fee_unknown'`.
  - `fees above the gap → tradable false, reason 'net_not_positive'`.
  - `missing book on one leg → no edge` (witness).
  - `threshold 'below' pairs the right sides`.
  - `exclusive NO basket of 4 legs at 0.70 each → payout 3, perShareCost 2.80`.
  - `edgeId is stable across leg order`; `booksSha256 changes when one level changes`.
  - `every returned edge passes validateEdge`; `an edge missing booksSha256 fails validateEdge`.
- [ ] **Step 2: Run** `node --test test/edges-detect.test.js` → FAIL.
- [ ] **Step 3: Implement** `detect.js`, the schema (all fields above required, `additionalProperties:false`; `annualized`/`daysToResolution`/`reason` nullable), and `validate.js`.
- [ ] **Step 4: Run** → PASS; `npm test` + `npx tsc --noEmit` green; the SpaceX parity 4/4 still passes.
- [ ] **Step 5: Commit** `git commit -m "feat(edges): detectEdges + schema-validated edge records"`

---

### Task 4: Ingest interface + poller (after the Task 0 gate)

**Files:**
- Create: `lib/ingest/poller.d.mts`, `lib/ingest/fees.d.mts`, `lib/ingest/poller.mjs`
- Test: `test/ingest-poller.test.js`

**Interfaces:**
- Produces (the contract the future streaming worker must also meet):
  - `listUniverse() → Promise<Event[]>`: active events with ≥ 2 markets, in the `classifyEventStructure` input shape, with `clobTokenIds` parsed via `parseClobTokenIds`.
  - `getBooks(tokenIds: string[]) → Promise<Map<string, {asks}>>`: missing tokens are absent from the map (never filled with defaults).
  - `feeFnOf(tokenId) → ((price:number)=>number) | null` (the formula from the spike; null when unknown), available after `listUniverse`/`getBooks` have loaded that token's market.
  - `createPoller({ fetchImpl = fetch, userAgent }) → { listUniverse, getBooks, feeFnOf }`.
  - `lib/ingest/fees.mjs`: `feeFnFromSchedule({ feesEnabled, feeSchedule }) → ((price:number)=>number) | null` (the rule below). `feeFnOf` uses it, and so does the edge cron on fee data read back from storage.
  - `listUniverse` keeps only the fields `classifyEventStructure` needs plus `feesEnabled`/`feeSchedule` per market, discarding each page after trimming (a full walk decodes ~1.27 GB of JSON; never hold whole pages).
- Endpoint details from Task 0 (measured 2026-12-01, see `notes/2026-12-edge-spike-findings-review.md`):
  - **Gamma paging:** `GET https://gamma-api.polymarket.com/events/keyset?closed=false&active=true&limit=100&after_cursor=<next_cursor>` → `{ events, next_cursor }`; stop when `next_cursor` is absent (do not stop on a short page). `limit` is capped at 100. Send `Accept-Encoding: gzip` (required above `limit=50`; Node `fetch` does it). Do not use the deprecated `/events?offset=`. Keep a leg only when `active && !closed && acceptingOrders !== false` and `parseClobTokenIds` yields tokens.
  - **Books:** `POST https://clob.polymarket.com/books`, JSON body `[{"token_id":"…"}, …]`, **batch size 500** (1,000 returns 400 `Payload exceeds the limit`; sizes between were not probed). Run up to 4 requests in flight. Each book's `asks` is sorted **descending** by price, so the best ask is the last element; a book may have empty `asks`, and a requested token may be missing from the response (leave it absent from the map).
  - **Fee field:** gamma market `feesEnabled` + `feeSchedule {rate, exponent, takerOnly}`; ignore the legacy `takerBaseFee`/`makerBaseFee` and `GET /fee-rate`. `feeFnOf(token)` returns `(p) => rate * p * (1 - p)` (per share, taker only) when `feesEnabled === true && feeSchedule.takerOnly === true && feeSchedule.exponent === 1`; returns `null` for any other exponent (formula unknown) and `(p) => 0` when `feesEnabled === false`.

- [ ] **Step 1: Write the failing tests** with an injected `fetchImpl` that records URLs and returns fixtures: paging follows `next_cursor` and stops only when it is absent (a short page with a cursor keeps going); single-market events are filtered out; tokens are batched at the spike's batch size; a 429 or 5xx response rejects loudly (no partial map is returned as complete); a token absent from the response is absent from the map; the User-Agent header is sent.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `poller.mjs` and `fees.mjs`; `index.d.ts` declares the function types for TS callers. Add a `fees.mjs` test: exponent 1 → `0.05·p·(1−p)`; exponent 2 → null; `feesEnabled:false` → 0 at any price.
- [ ] **Step 4: Run** → PASS; `npm test` + `tsc` green.
- [ ] **Step 5: Commit** `git commit -m "feat(ingest): poller behind the ingest interface"`

---

### Task 5: Storage — migration + event diff

**Files:**
- Create: `supabase/migrations/0017_edges.sql`, `supabase/migrations/0017_edges_down.sql`, `lib/edges-store.mjs`, `lib/edges-diff.mjs`
- Test: `test/edges-diff.test.js`

**Interfaces:**
- Tables:
  - `edges_current(id text pk, edge jsonb not null, first_seen_at timestamptz not null, updated_at timestamptz not null)`.
  - `edge_events(seq bigserial pk, edge_id text not null, kind text check (kind in ('opened','resized','closed')), at timestamptz not null default now(), edge jsonb not null, books jsonb, books_sha256 text)`, append-only (no update/delete grant to `authenticated`).
  - `scan_universe(id int pk check (id = 1), structures jsonb not null, fees jsonb not null, events int not null, refreshed_at timestamptz not null)`: one row, replaced by each complete universe refresh. `structures` = `Structure[]`; `fees` = `{ [tokenId]: { feesEnabled, feeSchedule } }`.
  - `edge_anchors(edge_id text pk, opened_seq bigint not null references edge_events(seq), per_share_cost numeric not null, shares numeric not null)`: the phase-3 scoring anchor, insert-once (`on conflict do nothing`, then re-read to confirm, gotcha 8).
  - RLS on for all four tables with **no policies** (deny-all to anon/authenticated), mirroring `market_history` (0006) and `cron_runs` (0015): the only reader/writer is the service role, from server-only modules. Explicit `service_role` grants on every table + `edge_events_seq_seq` inside the migration (gotcha 1). The screener (Task 7) reads through a server-only service-role module behind the authenticated layout, the same pattern as `lib/market-scan.mjs`; edge data is not per-tenant, so no firewall filter is needed.
- Produces:
  - `diffEdges(prev: Map<id,Edge>, next: Map<id,Edge>) → { opened: Edge[], resized: Edge[], closed: Edge[] }`, where resized = size change ≥ 25% or |Δ netPerShare| ≥ 0.005.
  - `writeUniverse({ structures, fees, events }) → Promise<void>`; `readUniverse() → Promise<{ structures, fees, refreshedAt } | null>`;
  - `readCurrent() → Promise<Map<id,Edge>>`; `writeScan({ next, diff }) → Promise<void>`: inserts events (opened/closed with `books` + `books_sha256`), inserts anchors for opened, then replaces `edges_current` with `next`. Service-role client, server-only (same pattern as `lib/cache.mjs`).

- [ ] **Step 1: Write the failing diff tests**: new id → opened; gone id → closed; size 100 → 80 → not resized; 100 → 74 → resized; net 0.130 → 0.134 → not resized; → 0.136 → resized; an unchanged edge emits nothing.
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement `edges-diff.mjs`. **Step 4:** run → PASS.
- [ ] **Step 5: Write the migration + down, and `scripts/gates/verify-edges-schema.mjs`.** Migrations in this repo are applied by the owner in the Supabase SQL editor (no CLI or DB URL here), so do NOT apply it. Write the verify script (D19 exit contract; prints the target ref via `scripts/operator-env.mjs`, dev by default, `--prod` opt-in): with the service-role client it inserts then reads back a row in each table (using a `verify-` prefixed id), deletes its own rows (except `edge_events`, which is append-only: use one clearly-marked row and leave it), and with the anon key asserts a `select` on each table returns no rows / is denied. Exit 2 with the recipe when the tables don't exist yet (migration not applied).
- [ ] **Step 6: Implement `edges-store.mjs`.** `npm test` + `tsc` green.
- [ ] **Step 7: Commit** `git commit -m "feat(edges): storage tables, event diff, store"`

---

### Task 6: Universe refresh + scan runner + both crons

**Files:**
- Create: `lib/scan-run.mjs`, `lib/universe-run.mjs`, `app/api/scan/route.ts`, `app/api/universe/route.ts`
- Modify: `middleware.ts` (add `/api/scan` and `/api/universe` to `isNonSessionApi`, gotcha 10), `vercel.json` (add `{ "path": "/api/universe", "schedule": "*/15 * * * *" }` and `{ "path": "/api/scan", "schedule": "* * * * *" }`)
- Test: `test/scan-run.test.js`, `test/universe-run.test.js`

**Interfaces:**
- Produces:
  - `runUniverseRefresh(deps, { budgetMs }) → Promise<{ status: 'complete'|'aborted', events, structures, ms, reason? }>`, `deps = { ingest: {listUniverse}, store: {writeUniverse}, log }`: `listUniverse` → `classifyEventStructure` each → `writeUniverse` only when the walk completed within budget; otherwise aborted and nothing written.
  - `runScan(deps, { budgetMs, now, maxUniverseAgeMs = 45 * 60_000 }) → Promise<ScanSummary>`, where `deps = { ingest: {getBooks}, store: {readUniverse,readCurrent,writeScan}, log } (Task 5 as built: `readCurrent() → Map<id, { edge, logged }>`; `diffEdges(prev, next)` takes that prev shape and `next: Map<id, Edge>`; `writeScan({ next, diff })` throws on an opened/closed event without books, so only `validateEdge`-passed edges, which always carry `booksUsed`, may reach it)` and `ScanSummary = { status: 'complete'|'aborted', structures, tokens, edges, tradable, opened, resized, closed, ms, reason? }`.
- Scan behavior: `readUniverse` (null or older than `maxUniverseAgeMs` → aborted, reason `universe_stale`, nothing written) → collect every leg token (YES and NO) from the stored structures → `getBooks` → `detectEdges` with `feeFnOf = token => feeFnFromSchedule(fees[token])` → `validateEdge` (an invalid edge is logged loudly and dropped) → if every step finished within `budgetMs` and no fetch failed: `diffEdges` + `writeScan`; otherwise `status:'aborted'` and **write nothing** (Review Focus 1). Log `tokens` and `ms` every run; this is the live check that the 1-minute scan fits.
- Both routes copy `/api/snapshot`'s timing-safe `CRON_SECRET` bearer check (fail closed), `runtime='nodejs'`, `dynamic='force-dynamic'`. `/api/universe`: `maxDuration = 300`, `budgetMs = 280_000`. `/api/scan`: `maxDuration = 60`, `budgetMs = 50_000` (it must finish before the next tick).

- [ ] **Step 1: Write the failing tests** with fake deps. Universe: a complete walk writes once with only structured events; a `listUniverse` rejection or budget overrun → aborted, `writeUniverse` not called. Scan: a complete scan writes once with the right diff; a missing universe or one older than 45 min → aborted `universe_stale`; a `getBooks` rejection → aborted, `writeScan` not called; a budget overrun → aborted, nothing written; an invalid edge is dropped and logged; fees come from the stored `fees` map.
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement. **Step 4:** run → PASS; `npm test` + `tsc` green.
- [ ] **Step 5: Local live check (dev):** `rm -rf .next && npx next build && npx next start -p <fresh port>`; `curl -H "Authorization: Bearer $CRON_SECRET" localhost:<port>/api/universe` → `status:'complete'` (record `ms` and `structures`), then the same for `/api/scan` → `status:'complete'` with `ms` < 50,000 (record `tokens` and `ms`; if it doesn't fit, STOP and report to the owner); the same call without the header → 401; a dev `edges_current` row count matches `summary.edges`.
- [ ] **Step 6: Commit** `git commit -m "feat(edges): scan runner + /api/scan cron"`

---

### Task 7: Screener page

**Files:**
- Create: `app/(app)/screener/page.tsx`, `components/screener/ScreenerTable.tsx`, `lib/screener-read.mjs`
- Modify: `components/zones/CommandBar.tsx` (add a "Screener" link next to the existing navigation)
- Test: `test/screener-read.test.js`

**Interfaces:**
- Produces: `readScreener({ family?, minNetCents?, minSizeUsd?, withinDays?, includeUntradable? }) → Promise<{ rows: ScreenerRow[], scannedAt: string|null }>`, where `ScreenerRow` is the spec §3 columns: family, event title, trade text (e.g. "YES Jun + NO Mar"), netPerShare, annualized, size in USD (shares × perShareCost), daysToResolution, quote age, tradable, link `/edge/{id}`. It reads `edges_current` through a server-only service-role module (deny-all RLS on edge tables; the page sits behind the authenticated `(app)` layout).
- Defaults: sort by `netPerShare` desc; `includeUntradable` off; untradable rows (when on) are visibly marked and sorted after tradable ones. An empty table shows "No edges right now" plus the last scan time, never placeholder rows. Filters live in URL search params.
- Style: LEDGER (D23): 0 radius, IBM Plex Mono for numbers, no blue on data.

- [ ] **Step 1: Write the failing tests** for the pure row-mapping + filtering helpers in `screener-read.mjs` (trade text for each family; filters; sort; untradable ordering).
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement helpers, page and table. **Step 4:** `npm test` + `tsc` + clean build green.
- [ ] **Step 5: Playwright check** on a fresh port, signed in on dev: `/screener` renders rows (or the empty state), filters change the URL and the rows, a row links to `/edge/{id}`, `/` still shows the watchlist unchanged, and there are 0 console errors. Save screenshots to `docs/screenshots/`.
- [ ] **Step 6: Commit** `git commit -m "feat(screener): edge screener page"`

---

### Task 8: Edge detail page

**Files:**
- Create: `app/(app)/edge/[id]/page.tsx`, `components/screener/EdgeDetail.tsx`
- Test: `test/edge-detail-format.test.js` (pure formatting helpers)

**Content:** the event and each leg (side, question, link to Polymarket); the walked book levels per leg; the maths, shown as `payout − cost − fees = net`, per share and total; size and annualized; the books' sha256 with a "recompute" check that re-hashes `booksUsed` client-side (reuse the `HashVerify` pattern and Task 3's `canonicalJson`); a fixed **resolution-risk note** (UMA disputes or ambiguous wording can break the guarantee; same-rules guard applied); first-seen time; a closed edge's history from `edge_events`.

- [ ] **Step 1: Write the failing tests** for the maths-line and trade-text formatters. **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `npm test` + `tsc` + build green.
- [ ] **Step 5: Playwright check:** open from a screener row; the hash recompute shows a match; tampering with one level in-page shows a mismatch; 0 console errors.
- [ ] **Step 6: Commit** `git commit -m "feat(screener): edge detail page with hash recompute"`

---

### Task 9: Verification gate + prod rollout (owner-gated)

**Files:**
- Create: `scripts/gates/verify-edges.mjs`

**Interfaces:** exit 0 = pass / 1 = real failure / 2 = not run by design + recipe (D19). Read-only. `--prod` via `scripts/operator-env.mjs`.

**Checks:** the stored universe is under 45 minutes old; `edges_current` was written in the last 5 minutes; for every `edges_current` row, `validateEdge` passes and re-hashing `booksUsed` equals `booksSha256`; every `opened` event has an anchor; no `edges_current` row has `tradable:true` with a non-positive net or an unknown fee.

- [ ] **Step 1:** implement; run on dev → exit 0 (after Task 6's live check has populated data).
- [ ] **Step 2: Owner gate:** show the dev output; the owner OKs the prod migration. Dry-run → show → owner names the action → apply `0017` to prod, then verify-after-apply as in Task 5.
- [ ] **Step 3: Owner gate:** push the branch and open a PR (CI `hermetic-tests` must be green); merge with `gh pr merge N --merge` and confirm with `gh pr view N --json state,mergeCommit` (D25).
- [ ] **Step 4:** after deploy, `node scripts/gates/verify-edges.mjs --prod` → exit 0. Add `verify-edges` to CONTEXT.md's verification commands and the gate inventory.
- [ ] **Step 5: Commit** `git commit -m "feat(edges): verify-edges gate; phase 1 live"`
