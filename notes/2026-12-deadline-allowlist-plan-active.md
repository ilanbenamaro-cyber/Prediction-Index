# Deadline allow-list Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deadline-family edges become tradable only when the rules text defines an explicit growing window and the pair's creation times can't open a gap.

**Architecture:** Ingest keeps `createdAt`/`startDate` per leg. The text-only classifier marks each deadline structure `rulesWindow` and each leg `createdLo`/`createdHi`. The detector computes a per-pair `deadlineVerified` with one pure function. The `verify-edges` gate reads the stored flag and recomputes it from the stored universe.

**Tech Stack:** Node ESM, `node --test`, TypeScript `tsc --noEmit` over `.d.mts`/JSDoc, Next.js build.

**Spec:** `notes/2026-12-deadline-allowlist-design-review.md` (approved by the owner 2026-12-07).

## Global Constraints

- Text-only and reject-first (D29): anything unrecognised → not verified. Never consult prices.
- Creation tolerance is exactly `10 * 60_000` ms: verified only if `createdHi(YES leg) ≤ createdLo(NO leg) + 10 min`.
- Unverified keeps `reason: 'deadline_unverified'` in the SAME precedence slot (`fee_unknown` > `past_end_date` > `deadline_unverified` > `below_min_order` > `net_not_positive`).
- `deadlineVerified` exists on deadline edges ONLY (omit-when-absent elsewhere, D15 spirit). The edge id, `booksSha256` and the reason enum don't change.
- An edge or structure written before this change (no `deadlineVerified`, no `rulesWindow`, no `createdLo`) counts as unverified and still passes the gate.
- Fixtures use live wording copied from `survey2.json` (side-session notes) — never invented phrasing (gotcha 12).

## Review Focus

1. Curly quotes / "immediately resolve" / leading preamble in the description → the primary sentence is still found. Pinned in Task 2.
2. A window whose END is the leg's own written date ("between market creation and December 31, 2026, 11:59 PM ET") → verified. Pinned in Task 2.
3. A description with two "resolve to Yes if" sentences → not verified (ambiguous). Two "Yes" sentences where only one says "if" (Arena) → verified. Pinned in Task 2.
4. Legs created in one batch in reverse order by seconds → verified; legs a day apart in the wrong order → not verified; createdAt unparseable → not verified. Pinned in Task 3.
5. The gate on an old universe (no `rulesWindow`) and a new edge claiming `deadlineVerified: true` → gate FAILS (recompute disagrees). Pinned in Task 4.

---

### Task 1: Ingest keeps leg creation times

**Files:**
- Modify: `lib/ingest/poller.mjs:15` (`MARKET_KEYS`)
- Test: `test/ingest-poller.test.js`

**Interfaces:**
- Produces: multi-leg trimmed markets carry `createdAt` and `startDate` (strings, as gamma sends them) when present.

- [ ] **Step 1:** Add the test `trimmed multi-leg markets keep createdAt and startDate`: a fake `/events/keyset` page with one 2-leg event whose markets have `createdAt: '2026-11-24T02:14:01.1Z'`, `startDate: '2026-11-24T02:14:30Z'` → `listUniverse()` result `markets[0].createdAt`/`.startDate` are equal to those; a single-leg event keeps neither (SLIM_KEYS unchanged). Follow the existing fake-fetch helper in that file.
- [ ] **Step 2:** Run `node --test test/ingest-poller.test.js` → FAIL.
- [ ] **Step 3:** Append `'createdAt', 'startDate'` to `MARKET_KEYS`.
- [ ] **Step 4:** Run the test again → PASS.
- [ ] **Step 5:** Commit `feat(ingest): keep leg createdAt/startDate for deadline creation-order check`.

### Task 2: Classifier — rules window + creation range

**Files:**
- Modify: `core/edges/structure.js`
- Test: `test/edges-deadline-allowlist.test.js` (new)

**Interfaces:**
- Produces: `export function primaryYesSentence(description: string): string | null`, `export function deadlineRulesWindow(description: string): boolean`, `export function legCreatedRange(m: {createdAt?, startDate?}): {lo:number, hi:number} | null`. A deadline structure gains `rulesWindow: boolean` (true only if EVERY leg's description passes AND no leg's question matches `ABOVE_RE`/`BELOW_RE`). Deadline legs from `toLeg` gain `createdLo`/`createdHi` (ms numbers, or `null` each when `legCreatedRange` is null). Threshold and exclusive output stays byte-identical.

Rules for the functions (from the spec):
- `primaryYesSentence`: collapse whitespace; split into sentences at `[.!?]` followed by whitespace and an uppercase letter or opening quote; keep sentences matching `/resolve to\s*["“”']?yes["“”']?\s+if\b/i`; return it only if there is exactly one, else null.
- `deadlineRulesWindow`: false if no primary sentence; false if it matches REJECT `/\b(as of|remains?|still|continu\w*|at the time of|closing (?:price|value))\b/i` or contains `on the (specified|listed) date` that isn't preceded by `11:59 ?(pm|p.m.) <tz> ` ; true only if it matches `between <START>,? and <END>` or `from <START>,? (until|to|through) <END>` where START = `market creation | (the )?creation of (this|the) market | this market['’]s creation | <Month> <d>, <yyyy>` and END = `[11:59 PM <tz> on ]the (specified|listed|stated) date | [11:59 PM <tz> on ]the date specified in the (title|question) | <Month> <d>, <yyyy>`.
- `legCreatedRange`: parse both with `Date.parse`; null if either is not finite; else `{lo: min, hi: max}`.

- [ ] **Step 1:** Write the failing tests. `deadlineRulesWindow` → true for these live primary sentences (copy whole first paragraphs from `survey2.json`): Iranian diplomat ("between market creation and the listed date, 11:59 PM ET"), Arena (two "Yes" sentences, one with "if"; "at any point between market creation and the specified date"), Bitcoin hit $100k ("from the creation of this market until 11:59 PM ET on the date specified in the title", "immediately resolve"), Pete Hegseth ("between market creation and December 31, 2026, 11:59 PM ET"), Trump impeached ("between July 24, 2025, and the specified date"), Putin/Zelenskyy ("between this market's creation and the specified date"), S&P bear market ("on any trading day between market creation and the listed date"), Erdoğan with curly quotes ("for any period of time between market creation and the specified date"), SpaceX mobile carrier ("between market creation and 11:59 PM ET on the specified date"). → false for: Axiom token ("by 11:59 PM ET on the date specified in the title"), OpenAI IPO ("by the listed date"), Merz ("for any period of time by the specified date"), ceasefire ("remains continuously in effect"), Cloudflare ("as of the time it is marked"), Tokenized stocks Coinbase ("by 11:59 PM ET on the specified date"), Marathon Fusion preamble with no window, Doge-1 ("If … by December 31, 2026, … this market will resolve to "Yes"" — no "Yes if"), a synthetic two-"Yes if" description, `''`, `null`. `legCreatedRange`: Ukraine leg (`createdAt 2026-10-20T21:48:38.605347Z`, `startDate 2026-10-20T21:48:47Z`) → lo/hi those ms; missing `startDate` → null; `'garbage'` → null. `classifyEventStructure`: a 3-leg diplomat board built with `mk()` (the existing helper pattern) with live descriptions + createdAt → `rulesWindow === true`, legs have numeric `createdLo <= createdHi`; the same board with Axiom-style descriptions → `rulesWindow === false`; a deadline board whose questions say "be above $5 by" → `rulesWindow === false` (if it still classifies as deadline); a threshold board's output has no `rulesWindow`/`createdLo` keys.
- [ ] **Step 2:** Run `node --test test/edges-deadline-allowlist.test.js` → FAIL.
- [ ] **Step 3:** Implement the three exports and wire them into `tryDeadline`/`classifyEventStructure`/`toLeg` (deadline only).
- [ ] **Step 4:** Run that test plus `node --test test/edges-structure.test.js test/universe-run.test.js` → all PASS.
- [ ] **Step 5:** Commit `feat(edges): deadline rules-window + leg creation range in the text-only classifier`.

### Task 3: Detector — per-pair verdict

**Files:**
- Modify: `core/edges/detect.js`, `core/edges/edge.schema.json`
- Test: `test/edges-detect.test.js`

**Interfaces:**
- Consumes: Task 2's `rulesWindow`, `createdLo`, `createdHi`.
- Produces: `export const DEADLINE_CREATION_TOLERANCE_MS = 600000`; `export function deadlinePairVerified(structure, yesLeg, noLeg): boolean` = `structure.rulesWindow === true` && all four created values finite && `yesLeg.createdHi <= noLeg.createdLo + TOL`. Deadline edges carry `deadlineVerified: boolean`. `reasonOf` returns `deadline_unverified` only when `family === 'deadline' && !deadlineVerified`. Schema: optional `"deadlineVerified": {"type":"boolean"}`.

- [ ] **Step 1:** Change the existing deadline tests to the new contract and add: `verified deadline pair is tradable` (structure `rulesWindow: true`, both legs `createdLo/Hi = T`) → `tradable true, reason null, deadlineVerified true`, `validateEdge` ok; `late leg created 5 min after early leg → verified`; `late leg created 11 min after → deadline_unverified`; `late leg created a day earlier → verified`; `rulesWindow false → unverified`; `createdLo null → unverified`; `old structure without rulesWindow → unverified, deadlineVerified false`; precedence: verified deadline + small book with min 5 → `below_min_order`; fee unknown still beats everything. Threshold edges have no `deadlineVerified` key. Keep the existing `edgeId` unchanged for the same legs.
- [ ] **Step 2:** Run `node --test test/edges-detect.test.js` → FAIL.
- [ ] **Step 3:** Implement as in Interfaces; candidates for deadline pass `(yes = legs[j], no = legs[i])` to `deadlinePairVerified`.
- [ ] **Step 4:** Run `node --test test/edges-detect.test.js test/edges-diff.test.js test/scan-run.test.js` → PASS.
- [ ] **Step 5:** Commit `feat(edges): deadline allow-list — per-pair verdict gates deadline_unverified`.

### Task 4: Gate — trust the flag, then recompute it

**Files:**
- Modify: `lib/verify-edges-checks.mjs` (+ its `.d.mts` if one exists), `scripts/gates/verify-edges.mjs`
- Test: `test/verify-edges-checks.test.js`

**Interfaces:**
- Consumes: Task 3's `deadlinePairVerified`.
- Produces: `expectedReason` uses `edge.family === 'deadline' && edge.deadlineVerified !== true`; the same in `expTradable`. `export function buildStructureIndex({structures}): Map<eventId, structure>`. `checkEdge(edge, { tokenFeeFn, logged, rowId, structureOf })`: for a deadline edge whose structure is found and whose YES/NO legs are both found by `marketId`, fail `deadlineVerified <flag> but universe recompute says <v>` when they differ; when not found, add nothing (the edge may predate the universe version).

- [ ] **Step 1:** Add the tests: `expectedReason` for a verified deadline (net>0) → null and for verified + below min → `below_min_order`; a legacy deadline edge with no flag → `deadline_unverified` passes `checkEdge`; a verified detected deadline edge passes `checkEdge` with a matching `structureOf`; the same edge checked against a structure with `rulesWindow: false` → exactly one failure naming the recompute; a forged `deadlineVerified: true, tradable: true` edge on an old structure (no `rulesWindow`) → fails.
- [ ] **Step 2:** Run `node --test test/verify-edges-checks.test.js` → FAIL.
- [ ] **Step 3:** Implement; in `scripts/gates/verify-edges.mjs` pass `structureOf: buildStructureIndex(decoded)` (or null when the universe didn't decode).
- [ ] **Step 4:** Run `npm test` → all PASS (count = 885 + new); `npx tsc --noEmit` → 0 errors.
- [ ] **Step 5:** Commit `feat(verify-edges): deadline verdict replayed from the stored universe`.

### Task 5: Live proof + docs

**Files:**
- Create: `scripts/dry/deadline-allowlist-dry.mjs` (read-only: `createPoller().listUniverse()` → classify → `getBooks` → `detectEdges`; prints boards, rulesWindow true/false, pairs verified/total, edges by reason, newly tradable edges with title/net. No env, no DB.)
- Modify: `CONTEXT.md` (D28 line: "Deadline gated until a phase-2 allow-list" → the allow-list rule + design link; Known debt: remove the deadline allow-list item, add "bare 'by' deadline boards (~150) stay gated")

- [ ] **Step 1:** `node scripts/dry/deadline-allowlist-dry.mjs` → numbers are close to the prototype (≈165 boards, ≈478 pairs; the edges live at that moment). Spot-check 10 verified and 10 rejected boards' primary sentences by eye; any false allow → back to Task 2 with that live wording as a new failing test.
- [ ] **Step 2:** `rm -rf .next && npx next build` → success. On dev: `next start -p <fresh port>` with `CRON_SECRET`, call `/api/universe` then `/api/scan`, then `node scripts/gates/verify-edges.mjs` → PASS.
- [ ] **Step 3:** Update CONTEXT.md as listed; commit `docs: deadline allow-list in CONTEXT + dry-scan script`.
- [ ] **Step 4:** Ask the owner before pushing; open the PR with the dry-scan report in the body.
