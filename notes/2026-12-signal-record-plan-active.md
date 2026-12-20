# Signal record (phase 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Score every published edge and calibration signal once its markets resolve, store each score insert-once with a
hashed resolution record, and show a `/track-record` page behind the login.

**Architecture:** Pure scoring in `core/record/` (qualifying event, leg finality, payout, P&L, hash). An hourly cron
`/api/score` (thin shell over `lib/score-run.mjs`, deps injected) reads the append-only event logs, asks gamma about
leg markets through `lib/ingest/`, and writes insert-once rows to `signal_scores` (migration 0021). The page reads only
those rows plus the event logs. `scripts/gates/verify-scores.mjs` replays every score read-only.

**Tech Stack:** Next.js App Router + TypeScript on Vercel, Supabase (service role, deny-all RLS), `node --test`.

**Spec:** `notes/2026-12-signal-record-design-active.md` (decisions O1–O8). Parent: `notes/2026-12-edge-screener-design-active.md`.

## Global Constraints

- Work only in the worktree `.worktrees/signal-record` on branch `feat/signal-record`. Commit per task (end messages with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`). Never push or open a PR without the owner's OK.
- `core/` stays pure (no I/O, no clock: pass `now`). No change to edge or calibration maths (`core/edges/*`,
  `core/calibration/*` except imports). The SpaceX parity fixture is never touched.
- Counted = `tradable === true` and `valueUsdOf(payload) >= DUST_USD` (`DUST_USD = 1`). Edge value = `edge.net`;
  calibration value = `signal.evPerShare * signal.shares` (identical to `lib/opportunities-format.mjs:70,88`).
- Qualifying event = lowest `seq` among `opened`/`resized` events of that id that are counted (O2). Not-counted basis =
  the insert-once anchor's `opened_seq` (`edge_anchors` / `calibration_anchors`).
- Leg settled = `closed === true` and (`umaResolutionStatus === 'resolved'` or `resolutionStatus === 'resolved'`) (O8).
  Final = settled + `outcomeOf(market) !== null` (`core/calibration/sample.js`). Settled + not clean = void.
  Absent from gamma's `closed=true` answer = not closed (open).
- No dollar totals anywhere on the page (O4). Guaranteed and statistical never mixed or summed (D31).
- Every Supabase read is paged (`readAllPages`, 1,000 cap). Insert-once writes re-read to confirm (gotcha 7).
- Gate exit contract D19: 0 pass · 1 fail · 2 not run + recipe. Prod mode is strictly read-only.
- Before verification: `rm -rf .next`; fresh port; full `npm test` + `npx tsc --noEmit` + clean build after any change.
- Migrations are applied by the owner in the SQL editor (dev, then prod after the PR). Never write to prod.

## Review Focus

- A leg market id gamma never returns (delisted / unknown) → the signal stays open forever, never crashes or voids;
  `verify-scores` lists such signals once every *other* leg is final (INFO).
- Overlapping scans wrote two `opened` events for one id (known phase-1 debt) → the qualifying event is the lower seq,
  deterministically; a replay picks the same one.
- An exclusive basket where two NO legs lose (should be impossible under `negRisk`) → scored with
  `payoutPerShare = n − 2`, `promisedMet = false`, a real loss; never thrown away.
- gamma `outcomePrices` / `outcomes` arriving as JSON strings (the normal case) and as arrays → same finality result.
- Payloads written before 2026-12-06 have no `eventSlug`/`eventTitle`/`slug` → page rows fall back to the first leg's
  `question` (edges) or `question` (calibration), never "undefined".

---

### Task 1: Value helper + log tradable flips and $1 crossings (O3)

**Files:**
- Create: `core/record/value.js`, `core/record/value.d.ts` only if tsc needs it (the repo types `.js` via JSDoc; follow `core/edges/detect.js`)
- Modify: `lib/screener-format.mjs:66` (re-export `DUST_USD` from core instead of defining it), `lib/edges-diff.mjs:11-17`
- Test: `test/record-value.test.js`, extend `test/edges-diff.test.js`

**Interfaces:**
- Produces: `DUST_USD = 1`; `valueUsdOf(payload): number` (calibration iff `payload.kind === 'calibration'`);
  `isCounted(payload): boolean` = `payload.tradable === true && valueUsdOf(payload) >= DUST_USD`.
- `isResized(prev, next)` additionally true when `prev.tradable !== next.tradable` or `isCounted(prev) !== isCounted(next)`.

- [ ] **Step 1: Failing tests.** `record-value.test.js`: `valueUsdOf({net: 2.5}) === 2.5`;
  `valueUsdOf({kind:'calibration', evPerShare: 0.02, shares: 100}) === 2`; `isCounted({tradable:true, net:1}) === true`;
  `isCounted({tradable:true, net:0.99}) === false`; `isCounted({tradable:false, net:5}) === false`.
  `edges-diff.test.js`: same shares/netPerShare but `tradable` false→true ⇒ resized; `net` 0.90→1.10 with shares and
  netPerShare moves under the thresholds ⇒ resized; 1.10→1.20 (both counted, small move) ⇒ not resized; a calibration
  pair crossing $1 via `evPerShare*shares` ⇒ resized.
- [ ] **Step 2:** `node --test test/record-value.test.js test/edges-diff.test.js` → FAIL (module missing / assertions).
- [ ] **Step 3:** Implement `core/record/value.js`; make `lib/screener-format.mjs` `export { DUST_USD } from '../core/record/value.js'`; extend `isResized`.
- [ ] **Step 4:** Run the two files → PASS. Then `npm test` (all green) and `npx tsc --noEmit` (0). Grep
  `scripts/gates/verify-edges*.mjs lib/verify-*-checks.mjs` for any replay of `isResized` thresholds; if one asserts the old
  rule, update it and its test in this task.
- [ ] **Step 5:** Commit `feat(record): count rule in core; scan logs tradable flips and $1 crossings (O3)`.

### Task 2: Pure scoring (`core/record/score.js`)

**Files:**
- Create: `core/record/score.js`
- Test: `test/record-score.test.js` (fixtures inline; gamma markets as live-shaped objects with string-encoded arrays)

**Interfaces:**
- Consumes: `isCounted` (Task 1), `outcomeOf` from `core/calibration/sample.js`, `canonicalJson` from `core/edges/detect.js`.
- Produces:
  - `qualifyingEvent(events: {seq:number, kind:string, payload:object}[]): {seq, payload} | null`
  - `legState(market: object | undefined): {state: 'open'|'final'|'void', won1?: 0|1, record: LegRecord|null}` where
    `LegRecord = {marketId, closed, umaResolutionStatus, resolutionStatus, outcomes, outcomePrices, closedTime}`
    (raw gamma strings kept as received; `null` for missing fields; `record` null when market undefined).
  - `scoreSignal(kind: 'edge'|'calibration', payload: object, marketsById: Map<string, object>):`
    `{status: 'open'} | {status: 'void', reason: 'not_clean_outcome', legs, resolutionSha256} |`
    `{status: 'scored', legs, resolutionSha256, shares, cost, fees, paid, pnl, ret, promisedMet|null, won|null}`
    where `legs = [{...LegRecord, token, side, won: boolean|null}]`, `resolutionSha256 = sha256(canonicalJson(legs))`.
  - `awaitingResolution(markets: object[], nowMs: number): boolean` = some leg closed, not settled, `closedTime` > 7 days before `nowMs`.

Rules (from spec §5): leg won = (side YES and outcome 1) or (side NO and outcome 0). Edge: `cost = shares*perShareCost`,
`fees = gross − net`, `paid = shares * Σ won`, `pnl = paid − cost − fees`, `ret = pnl/(cost+fees)`,
`promisedMet = Σwon ≥ payout`, `won = null`. Calibration: `fees = shares*perShareFee`, `paid = shares*(won?1:0)`,
`won` set, `promisedMet = null`. Any leg open ⇒ `open` (even if another is void). All legs settled and any not clean ⇒ `void`.
All numbers `r6` (copy the one-liner from `core/edges/detect.js:7`).

- [ ] **Step 1: Failing tests**, one `test()` each:
  `qualifyingEvent` picks first counted among [opened untradable seq 5, resized counted seq 9, opened counted seq 12] → 9;
  two counted opened seq 3 and 4 → 3; `closed` events ignored; none counted → null.
  `legState`: closed + uma resolved + `'["1","0"]'` → final won1 1; closed + `resolutionStatus:'resolved'` + uma null
  + `'["0","1"]'` → final won1 0; arrays instead of strings → same; settled + `'["0.5","0.5"]'` → void; closed, neither
  status → open; `closed:false` → open; undefined → open with record null.
  `scoreSignal` edge threshold (YES low + NO high, perShareCost 0.97, shares 100, gross 3, net 2.6): low market
  resolves 1 and high resolves 0 (price between) → Σwon 2, paid 200, cost 97, fees 0.4, pnl 102.6, promisedMet true;
  low 1 and high 1 → Σwon 1, paid 100, pnl 2.6, promisedMet true; deadline pair paying 2; exclusive 3
  NO legs all won (payout 2 promised) → Σwon 3, promisedMet true; exclusive two NO lose → Σwon 1 < 2 → promisedMet false.
  Calibration NO side, outcome 0 → won true, paid = shares. One leg open + one void → open. Hash: same inputs → same
  hex; changing one `outcomePrices` string changes it. `awaitingResolution`: closed 8 days, no status → true; 6 days → false.
- [ ] **Step 2:** `node --test test/record-score.test.js` → FAIL.
- [ ] **Step 3:** Implement `core/record/score.js` with the signatures above.
- [ ] **Step 4:** → PASS; `npm test`, `npx tsc --noEmit` green.
- [ ] **Step 5:** Commit `feat(record): pure scoring — qualifying event, leg finality (O8), payout, P&L, resolution hash`.

### Task 3: Migration 0021 `signal_scores`

**Files:**
- Create: `supabase/migrations/0021_signal_scores.sql`, `supabase/migrations/0021_signal_scores_down.sql`
- Test: `test/record-migration.test.js` (static, same style as `test/edges-append-only-migration.test.js`)

**Interfaces:**
- Produces table `public.signal_scores`: `id bigserial pk`, `kind text check in ('edge','calibration')`,
  `signal_id text not null`, `basis text check in ('qualified','anchor')`, `event_seq bigint not null`,
  `status text check in ('scored','void','excluded')`, `reason text`, `legs jsonb not null`,
  `resolution_sha256 text not null`, `shares numeric`, `cost numeric`, `fees numeric`, `paid numeric`, `pnl numeric`,
  `ret numeric`, `promised_met boolean`, `won boolean`, `scored_at timestamptz not null default now()`,
  `supersedes bigint references public.signal_scores(id)`.
  Partial unique index `(kind, signal_id, basis) where supersedes is null`; unique index on `supersedes` (one correction per row).

- [ ] **Step 1: Failing static test:** RLS enabled; `revoke update, delete, truncate on public.signal_scores from public, anon, authenticated, service_role;`
  `grant select, insert on public.signal_scores to service_role;` `grant usage, select on sequence public.signal_scores_id_seq to service_role;`
  no grant of update/delete/truncate anywhere; `notify pgrst, 'reload schema';`; the partial unique index text;
  down drops the table.
- [ ] **Step 2:** run → FAIL. **Step 3:** write both SQL files. **Step 4:** run → PASS.
- [ ] **Step 5:** Commit `feat(record): migration 0021 signal_scores (insert-once, deny-all RLS)`.
- [ ] **Step 6 (owner action, dev only):** ask the owner to apply `0021_signal_scores.sql` in the **dev** SQL editor
  (`dxoyxjxc…`). Then verify-after-apply (gotcha 1): a dev service-role `select` with `limit 0` succeeds; a dev delete
  probe on id `-1` is denied. Record the result in the run log at the bottom of this plan.

### Task 4: gamma lookup by id in the ingest interface

**Files:**
- Modify: `lib/ingest/poller.mjs` (add to the returned object), `lib/ingest/poller.d.mts`
- Test: extend `test/ingest-poller.test.js` (stub `fetchImpl`)

**Interfaces:**
- Produces: `getClosedMarkets(ids: string[]): Promise<Map<string, object>>` — GET
  `${GAMMA}/markets?closed=true&limit=<n>&id=<a>&id=<b>…` in batches of `GAMMA_IDS_PER_CALL` (export it; start 50),
  using the existing `requestJson` + `withRetry`; a non-array body throws; the map holds only returned markets keyed by
  `String(m.id)`.

- [ ] **Step 1: Failing tests:** 120 ids → 3 calls, each URL has `closed=true` and ≤ 50 `id=`; returned map keyed by
  string id; an id not returned is absent; a body `{"type":"validation error"}` throws with the endpoint name.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. Then one live probe (public gamma, read-only):
  a node one-liner calling `createPoller().getClosedMarkets` with 50 ids taken from
  `/markets?closed=true&limit=50` returns 50; if gamma caps lower, lower `GAMMA_IDS_PER_CALL` and its test.
- [ ] **Step 5:** Commit `feat(ingest): getClosedMarkets(ids) — closed markets by id, batched`.

### Task 5: Score store, runner, cron route

**Files:**
- Create: `lib/record-store.mjs`, `lib/score-run.mjs`, `app/api/score/route.ts`
- Modify: `lib/cron-route-status.mjs` (exempt exact `/api/score`), `vercel.json` (add `{ "path": "/api/score", "schedule": "0 * * * *" }`)
- Test: `test/score-run.test.js`, `test/record-store.test.js` (fake client like `test/edges-store.test.js`), extend `test/cron-route-status.test.js`

**Interfaces:**
- `record-store.mjs` (server, service role, `client = db()` default param like `lib/edges-store.mjs`):
  - `readSignalLogs(client): Promise<{kind, signalId, events: {seq, kind, payload}[], anchorSeq: number|null}[]>` —
    pages `edge_events` (`edge_id, seq, kind, edge`) and `calibration_events` (`signal_id, seq, kind, signal`) ordered by
    seq, plus both anchor tables; a missing calibration table ⇒ no calibration entries (same `isMissingTable` rule as
    `lib/opportunities-read.mjs:22`).
  - `readLiveScores(client): Promise<Set<string>>` of `${kind}|${signalId}|${basis}` for rows with no superseding row.
  - `insertScores(rows, client): Promise<void>` — plain insert in chunks of 200; on unique violation (`23505`) re-read
    and require an existing live row for that key (another run won), otherwise throw; then re-read every key and throw
    if any is missing.
- `score-run.mjs`: `runScore(deps: {store, ingest: {getClosedMarkets}, log}, {now: number, budgetMs: number, maxSignals = 2000}):`
  `Promise<{status: 'complete'|'aborted', candidates, scored, voided, open, awaiting, remaining, errors}>`.
  For each log: qualified basis = `qualifyingEvent(events)`; if null, anchor basis = event at `anchorSeq`. Skip keys
  already live. Collect leg market ids, `getClosedMarkets` once per run, `scoreSignal`, insert non-open results.
  Over budget or `maxSignals` ⇒ stop, `remaining` > 0, still `complete`. A gamma or DB error ⇒ `aborted`, nothing
  further written in that run.
- Route: copy `app/api/scan/route.ts` shape (bearer, fail closed, `maxDuration = 60`, `BUDGET_MS = 50_000`,
  `httpStatusForRun`).

- [ ] **Step 1: Failing tests:** runner with fake store/ingest: counted edge with both legs final → one `qualified`
  row; never-counted edge → one `anchor` row; already-live key skipped; one leg absent → open, no row; gamma throws →
  `aborted`, `insertScores` not called; `maxSignals: 1` with 2 candidates → `remaining: 1`. Store: 23505 with existing
  live row → no throw; 23505 without → throws; confirm re-read missing key → throws. Route status: `/api/score` and
  `/api/score/x` exempt, `/api/scores` not.
- [ ] **Step 2:** FAIL. **Step 3:** implement store, runner, route, cron entry, exemption. **Step 4:** PASS + `npm test` + tsc.
- [ ] **Step 5:** Commit `feat(record): hourly /api/score — insert-once scores from the event logs`.

### Task 6: Read-only gate `verify-scores`

**Files:**
- Create: `lib/verify-scores-checks.mjs`, `scripts/gates/verify-scores.mjs`
- Test: `test/verify-scores-checks.test.js`

**Interfaces:**
- Pure checks: `checkScoreRow(row, payload, marketsById)` (recompute with `scoreSignal`; mismatch on any number,
  status, or `resolution_sha256` ⇒ failure text; a gamma change since scoring ⇒ failure "resolution changed — correction
  needed"); `checkQualifying(row, events)` (row.event_seq equals `qualifyingEvent(events).seq` for `qualified`, anchor
  seq for `anchor`); `checkUnscored(logs, live, marketsById, nowMs, scoredAtMax)` (all legs final, no live row, newest
  leg `closedTime` > 2 h ago ⇒ failure); `awaitingList(...)` (AMBER/INFO lines, not failures); `summaryLine`.
- Script: mirrors `scripts/gates/verify-edges.mjs` (exit 2 on missing table with recipe naming
  `0021_signal_scores.sql`; `--prod` via `resolveTarget`; only `select`s; `count:'exact'` cross-check; final line
  `PASS (N scored, V void, X excluded, O open, A awaiting)` or `FAIL (...)`).

- [ ] **Step 1: Failing tests** for each pure check (match, numeric mismatch, hash mismatch, wrong event_seq, unscored
  > 2 h, awaiting not a failure, excluded rows skipped by the replay but counted).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + `npm test` + tsc.
- [ ] **Step 5:** Commit `feat(record): verify-scores read-only gate`.

### Task 7: Operator exclusions and corrections (O7)

**Files:**
- Create: `scripts/ops/record-supersede.mjs`, `lib/record-supersede.mjs` (pure row builder)
- Test: `test/record-supersede.test.js`

**Interfaces:**
- `buildSupersede({live, mode: 'exclude'|'correct', reason, rescored?}): row` — exclude copies the live row's numbers
  (would-be P&L kept), sets `status 'excluded'`, `reason`, `supersedes = live.id`; correct takes a fresh `scoreSignal`
  result. Throws on missing reason, on superseding an already-superseded row, on `correct` with identical hash.
- Script: `node scripts/ops/record-supersede.mjs --exclude <kind>:<signalId> --reason "<text>" [--prod] [--apply]` and
  `--correct <kind>:<signalId> [--prod] [--apply]`; dry by default (prints the row); `--apply` inserts and re-reads.
  `--exclude` with no live row yet writes an `excluded` row with null money fields and `event_seq` of the qualifying event.

- [ ] Steps 1–5 as usual (tests for each throw and each row shape). Commit `feat(record): operator exclude/correct rows (O7)`.

### Task 8: Track-record page

**Files:**
- Create: `lib/record-format.mjs` (pure), `lib/record-format.d.mts`, `lib/record-read.mjs` (server-only),
  `app/(app)/track-record/page.tsx`, `components/record/TrackRecord.tsx`
- Modify: `components/shell/NavLinks.tsx` (add `{ href: '/track-record', label: 'Track record' }`, short label `Record`),
  `app/globals.css` (only if new classes are needed, using existing tokens)
- Test: `test/record-format.test.js`

**Interfaces:**
- `record-read.mjs`: `readTrackRecord(): Promise<{scores: Row[], logs: (from readSignalLogs), bins: Map<binsVersion|binKey, bin>}>`.
- `record-format.mjs`: `buildTrackRecord({scores, logs, nowMs}) → {guaranteed: Card, statistical: Card, binsHeld: BinRow[], scored: TableRow[], notCounted: TableRow[], lastScoredAt}`;
  `Card = {scored, promisedMetOrWon: [x, n], medianReturn: number|null, open, void, excluded, awaiting, byFamily?: {family, scored}[]}`;
  `BinRow = {binsVersion, binKey, predicted: {rate, lo, hi}, observed: {k, n, rate}}` from counted, resolved
  calibration scores, keyed by the qualifying payload's `binsVersion` + `binKey`, predicted from the payload's `bin`.
  Live row per key = the one not superseded. Excluded rows are listed but not in `scored`/median. Void rows in `scored`
  table with reason, not in median. Open = counted logs with no live `qualified` row.
- Page copy (exact): title "Track record"; sub-line "Every edge we published as tradable (≥ $1), scored at its first
  qualifying quote. Scored hourly · last {time}"; statistical card label "statistical, not guaranteed"; zero states
  "Collecting"; not-counted fold "Not counted: {n} logged signals that weren't tradable ≥ $1 when published (hypothetical scores)"
  plus one line: "Signals whose tradable flip happened before {RECORD_FLIP_LOG_FROM} left no event and are listed here." (`RECORD_FLIP_LOG_FROM` is a constant in `lib/record-format.mjs`, set in Task 9 to the prod deploy date of Task 1.)

- [ ] **Step 1: Failing tests:** cards from a mixed fixture (2 edge scored, 1 void, 1 excluded, 1 open, 1 calibration
  won); median ignores void/excluded; no field anywhere in the output is a dollar sum across rows (assert the output keys);
  binsHeld groups two versions of one binKey into two rows; empty input ⇒ all counts 0 and `medianReturn null`;
  row label fallback to the leg question when no eventTitle.
- [ ] **Step 2:** FAIL. **Step 3:** implement format, read, page, component (D31 tokens; layout A from the mockup:
  `.superpowers/brainstorm/52986-1796629719/content/track-record-layout.html` in the main checkout). **Step 4:** PASS + `npm test` + tsc + `rm -rf .next && npx next build`.
- [ ] **Step 5:** Commit `feat(record): /track-record page (layout A) + nav`.

### Task 9: Dev run, gates, visual check, docs

- [ ] **Step 1:** Dev env loaded (CONTEXT "Verification commands"); `next start` on a fresh port with `CRON_SECRET`;
  `curl -H "Authorization: Bearer $CRON_SECRET" localhost:<port>/api/score` → 200 with a summary; run it twice; the
  second run scores 0 new.
- [ ] **Step 2:** `node scripts/gates/verify-scores.mjs` (dev) → PASS line. `node scripts/gates/verify-edges.mjs` → PASS.
- [ ] **Step 3:** Built-in browser on `/track-record` at 1440×900 and 375×812, 0 console errors; screenshot both
  (owner signs in themselves; never type a password).
- [ ] **Step 4:** With owner permission, read-only prod sizing: counted signals, scored-if-run counts via
  `node scripts/gates/verify-scores.mjs --prod` (exit 2 until 0021 is on prod; then a read-only summary). Record numbers below.
- [ ] **Step 5:** Update `CONTEXT.md` (stack line for `/api/score`, decision D33 = O1–O8 summary, verification command,
  gotcha on gamma `closed=true` id lookups + oracle `resolutionStatus`), keep it ≤ 200 lines. Commit.
- [ ] **Step 6:** Whole-branch review (`superpowers:requesting-code-review`), fix findings, re-run gates.
- [ ] **Step 7:** Ask the owner for OK → push, PR, CI green, `gh pr merge N --merge` (D25), verify merge commit.
- [ ] **Step 8:** Owner applies 0021 on **prod**; verify-after-apply read-only; deploy; after the first hourly run
  `node scripts/gates/verify-scores.mjs --prod` → PASS. Record below.

## Run log

- **2026-12-07, Tasks 1–8:** built subagent-driven with per-task spec + quality review, then a whole-branch review and
  one fix wave (F1–F6, M1–M8). Rulings R1–R13 recorded in the SDD ledger; R10 (flip logging only into counted) and R7
  (24 h unscored) changed the spec, which was updated.
- **2026-12-07, Task 9 (dev):** 0021 applied on dev in the SQL editor; grants checked with the service-role key: select
  ok, update/delete 42501, anon select 42501. `next start` on a fresh port: `/api/score` → 58 candidates, 6 scored;
  rerun → 0 new. One error: the dev-only schema-probe fixture `verify-edges-schema-LEAVE-ME` (no legs) → owner ruling
  **R14**: skip exactly that (edge, id) and report it (555aaad). After R14: `/api/score` 200, 0 errors;
  `verify-scores` PASS (6 rows replayed, 59 open, 1 fixture skipped); `verify-edges` PASS after a local universe + scan
  refresh (the scan logged the first qualified-basis candidate under R10). `/track-record` at 1440×900 and 375×812:
  0 console errors, no page overflow (table scrolls in its wrapper).
- **2026-12-07, prod sizing (read-only, guarded client):** 1,093 candidates (1,068 edge/anchor, 21 edge/qualified,
  4 calibration), 557 due, 0 errors; ~180 new edge signals/day; 5,763 leg lookups = 119 gamma calls in 6 slices, 17.0 s;
  `readSignalLogs` 6.2 s for 9.5k events. R13 is far off; the growing log read is the real limit (known debt).
- **2026-12-07, prod migration:** owner said "Apply on prod"; 0021 (sha256 d64793ad…) run in the prod SQL editor →
  "Success". Grants: select ok (0 rows), update/delete 42501, anon select 42501. Pending: merge → `verify-scores --prod`.
