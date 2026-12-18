# Deadline "by" rule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deadline boards whose rules say "Yes if <one-off event> by <the leg's own date>" become verified, and the
sentence splitter stops cutting after "U.S."/"J.D.". D33 is unchanged otherwise.

**Architecture:** All wording logic stays in the text-only allow-list section of `core/edges/structure.js`.
`deadlineWindowEnd` learns a second form; `tryDeadline` requires one form across legs. `rulesWindow` keeps its
name/type, so the universe, `detect.js`, `edge.schema.json` and `verify-edges` are untouched. The dry script proves it live.

**Tech Stack:** Node ESM, `node --test`, `tsc --noEmit` over JSDoc/`.d.mts`, Next.js build.

**Spec:** `notes/2026-12-deadline-by-rule-design-review.md` (owner-approved 2026-12-08). Predecessor:
`notes/2026-12-deadline-allowlist-design-review.md` (D33).

## Global Constraints

- Text-only, reject-first (D29/D33): anything not recognised → not verified. Never consult prices.
- `deadlinePairVerified` and `DEADLINE_CREATION_TOLERANCE_MS = 600000` are unchanged; a `by` board passes the same
  symmetric 10-min creation span.
- Fixtures are **live wording, verbatim**, copied from the side-session notes file
  `boards-2026-12-08.json` (folder `side-session-notes/local_6b894d9a-…`; `legs[].description`) — never invented
  phrasing (gotcha 12). Synthetic strings only for the explicitly synthetic tests named below.
- Event verbs (spec, verbatim): launches / is launched, completes, announces / is announced, releases / is released,
  is made available, makes … available, signs, is reached, withdraws, performs, grants, is declared, is called,
  agrees, commits, is passed, is sentenced, is convicted, enters, is arrested / detained, delivers / has delivered,
  occurs, scores, pleads guilty, awards, is activated, adds, arrives, departs, is sworn in, confirms / is confirmed,
  designates, publishes, issues, files, submits, takes a qualifying (action), is traded, is impeached.
- State verbs (reject): cease(s), leave(s)/left, dissolved, in effect, takes effect, unable, reinstated, scheduled,
  recognize(s), end(s), fall(s), has/have been, become(s), is out, is ranked, control(s), is in office.
- Start words (reject, `by` form): between, from, since, after, following, starting, beginning, before, prior to.
- Comparison words (reject, `by` form): above, below, greater than, less than, more than, at least, at most, or more,
  or less, higher than, lower than, equal to.
- Copula participles allowed after `is|are|was|were|be|being`: made, launched, announced, released, reached, declared,
  called, passed, sentenced, convicted, arrested, detained, confirmed, activated, sworn, traded, impeached.
- `by` form: `RULES_REJECT_RE` runs on the WHOLE description; the other D33 paragraph checks run on the primary
  paragraph as today. "must be" sentences in other paragraphs do NOT gate (owner decision: event qualifiers).
- Both forms: exactly one `resolve to "Yes" if` OCCURRENCE in the whole description.
- Owner rules: dev Supabase is `dxoyxjxcfbgygvjvrrfk`, prod `pcmdavmstcwxjpmpmhce` — this plan touches dev only;
  never push/PR without the owner's OK; `rm -rf .next` before builds; background `npx next start -p <fresh port>`.

## Review Focus

1. A `by` sentence with two `by <END>` phrases → not verified (no live case; synthetic). Pinned in Task 2.
2. A non-ET timezone after the END ("by the specified date, 11:59 PM Syria Standard Time"; the live Israel boards are
   rejected by rule 6, so synthetic: the Saxony sentence with "ET" replaced by "Syria Standard Time") → verified. Task 2.
3. The announcement exemption must cover only the copula check: "X is CEO and announces that …" → rejected; live
   "announces that he is running … by the specified date" → verified. Task 2.
4. Odd quote pairs in the Yes phrase (live Trump impeachment `“Yes“`) are still counted as one occurrence. Task 1.
5. A board whose legs mix forms (one window, one `by`) → `rulesWindow false`. Task 2.

---

### Task 1: Splitter fix + whole-description "Yes if" count

**Files:**
- Modify: `core/edges/structure.js` (`SENTENCE_SPLIT`, `primaryYesSentence`)
- Modify: `test/fixtures/deadline-rules-live.json` (add `window.rubioSecState`, `window.scotusJustice` — live, from the
  2026-12-08 notes file)
- Test: `test/edges-deadline-allowlist.test.js`

**Interfaces:**
- Produces: `primaryYesSentence(description): string | null` — same signature; returns null unless the WHOLE
  description has exactly one `YES_IF_RE` occurrence; sentences no longer split after `\b[A-Z]\.` or after
  `Inc.|Corp.|Ltd.|Co.|Jr.|Sr.|St.|Mr.|Mrs.|Ms.|Dr.|vs.|No.`.

- [ ] **Step 1: Write the failing tests**
  - `splitter keeps "U.S." / "J.D." / "H.W." inside the sentence`: for live Rubio, Vance-announces, Bush-departs
    descriptions, `primaryYesSentence(d)` ends with `11:59 PM ET.` (assert `/11:59 PM ET\.$/`).
  - `live window rules verify` loop now includes `rubioSecState` and `scotusJustice` (via the fixture) → true.
  - `"Inc." does not end a sentence`: live DOJ-charges-AMD description → `primaryYesSentence` contains
    `between market creation and the specified date`.
  - `two "Yes if" in one sentence → null` (synthetic): `'This market will resolve to "Yes" if A happens, or resolve to "Yes" if B happens, between market creation and the specified date.'` → `null`, `deadlineRulesWindow` false.
  - `odd quote pair counts once`: live Trump-impeached description → `primaryYesSentence` non-null (its verdict
    stays false: written start).
  - Every existing test in the file keeps passing unchanged.
- [ ] **Step 2:** `node --test test/edges-deadline-allowlist.test.js` → the new tests FAIL.
- [ ] **Step 3:** Implement: lookbehinds `(?<!\b[A-Z]\.)` and the abbreviation list with its period; count
  `YES_IF_RE` matches (global copy) over the whole description, return null unless 1, then return the sentence.
- [ ] **Step 4:** `node --test test/edges-deadline-allowlist.test.js test/edges-structure.test.js test/universe-run.test.js` → PASS.
- [ ] **Step 5:** Commit `fix(edges): sentence splitter keeps initials (U.S., J.D.); one "Yes if" per description`.

### Task 2: The `by` form

**Files:**
- Modify: `core/edges/structure.js` (`deadlineWindowEnd`, new `deadlineRulesForm`, `tryDeadline`)
- Modify: `test/fixtures/deadline-rules-live.json` — move `noWindow.axiom`, `noWindow.openaiIpo`,
  `noWindow.coinbase` to a new `by` key; add live `by.*` and `noBy.*` boards listed below.
- Test: `test/edges-deadline-allowlist.test.js` (change the test "classifier: bare 'by' rules (live Axiom wording)
  → rulesWindow false" to expect `true`)

**Interfaces:**
- Consumes: Task 1's `primaryYesSentence`.
- Produces: `export function deadlineRulesForm(description): 'window' | 'by' | null`;
  `deadlineWindowEnd(description): string | null` returns the END text for either form (unchanged signature);
  `deadlineRulesWindow` = `deadlineRulesForm(d) !== null`. `tryDeadline` sets `rulesWindow` true only if every leg's
  `endOk` passes, all legs return the SAME form, and no question matches `ABOVE_RE`/`BELOW_RE`.

`by`-form algorithm (order is the builder's; all must hold): no D33 window match; `EXTERNAL_RULES_RE` false on the
description; `RULES_REJECT_RE` false on the WHOLE description; `CONDITION_REJECT_RE` false on the primary paragraph
(quoted "No" stripped); exactly one `\bby <W_END>` in the sentence; `ON_DATE_RE` false on the paragraph minus that
phrase; then on the sentence minus that phrase (`rest`): no start word, no comparison word, no state verb, at least
one event verb, and no copula followed by a non-allowed participle in `rest` with `announc(es|ed) that …` (up to the
`by` phrase) removed. END value = the `W_END` capture.

- [ ] **Step 1: Write the failing tests** (live wording unless marked synthetic)
  - `live "by" rules verify` loop over `LIVE.by` → `deadlineRulesForm(d) === 'by'`. Boards (all checked against the
    final rule on the 2026-12-08 snapshot): axiom, openaiIpo, coinbase (makes … available), newsomRun (announces
    that he is running; "U.S."), vanceRun ("J.D."), vucicArrested, grok5 (is made available), gpuFutures (is traded),
    bitcoinHalving (occurs), ronaldo (scores), saxonySnapElection (is called; written END December 31, 2026),
    nordStream (delivers … at any point by).
  - `live rules outside the "by" form do NOT verify` loop over `LIVE.noBy` → `deadlineRulesForm(d) === null`:
    cuba ("ceases to exercise"), voxLeaves, malaysiaDissolved, socialSecurityUnable, ukSocialMediaBan ("takes
    effect"), elSalvadorHaiti (two "Yes if"), anthropicSp500 ("on or before"), teslaRoadster ("at least one"),
    bitcoin150k ("greater than"), clavicularSentenced ("remain open" in another paragraph — rule 6),
    anthropicBankruptcy ("at the time of the filing" — rule 6), coreweaveDowngrade ("As of market creation" — rule 6),
    ussGeorgeHWBush ("remain open" — rule 6), fdaSkinVaccine ("continuation" — rule 6). Existing `noWindow.merz` and
    `noWindow.marathon` stay rejected.
  - Synthetic: `two "by <END>" → null`: `'This market will resolve to "Yes" if X launches a token by the specified date, 11:59 PM ET, or by December 31, 2026.'`
  - Synthetic: `state copula rejects`: `'This market will resolve to "Yes" if Jane Doe is CEO of Acme and announces a merger by the specified date, 11:59 PM ET.'` → null.
  - Synthetic: `announcement content is exempt from the copula check`: newsomRun live → `'by'` (same as loop; assert
    explicitly).
  - `classifier: live Axiom board → rulesWindow true` (renamed existing test; same `mk()` helper).
  - `classifier: mixed forms → rulesWindow false`: one leg live diplomat (window) + one leg live Axiom (by), dates
    made consistent with the questions → `rulesWindow === false`.
  - `classifier: "by" board with a written END ≠ leg date → rulesWindow false`: live saxonySnapElection description
    (END December 31, 2026) on a leg whose question says "by June 30, 2026".
  - Synthetic: `non-ET timezone after the END verifies`: saxonySnapElection with "11:59 PM ET" → "11:59 PM Syria
    Standard Time" → `'by'`.
  - `pair: "by" board, legs created a day apart (either order) → deadlinePairVerified false; same batch → true`
    (import `deadlinePairVerified` from `core/edges/detect.js`).
  - Every `LIVE.window` and remaining `LIVE.noWindow` fixture keeps its verdict.
- [ ] **Step 2:** `node --test test/edges-deadline-allowlist.test.js` → new tests FAIL.
- [ ] **Step 3:** Implement per the algorithm and Global Constraints lists.
- [ ] **Step 4:** `npm test` → all PASS; `npx tsc --noEmit` → 0 errors.
- [ ] **Step 5:** Commit `feat(edges): deadline "by" rule — one-off event verbs by the leg's own date (D36)`.

### Task 3: Dry scan with forms + baseline, live proof, dev gates

**Files:**
- Modify: `scripts/dry/deadline-allowlist-dry.mjs`

**Interfaces:**
- Consumes: `deadlineRulesForm` (Task 2).
- Produces: report gains `boardsByForm: {window, by, none}`; `--json out.json` also writes
  `verdicts: {[eventId]: 'window'|'by'|null}`; `--baseline prev.json` adds `lost: [{title, was}]` (boards verified in
  the baseline, not now) and `gained: [{title, form, rule}]` (the primary sentence for reading by eye).

- [ ] **Step 1:** Before switching code: on `origin/main`'s structure.js (e.g. `git stash`-free: a temporary
  `git worktree add /tmp/<x> origin/main` with symlinked node_modules), run the OLD script with `--json` to save a
  baseline; record the counts. Remove the temp worktree after.
- [ ] **Step 2:** Implement the report fields; run `node scripts/dry/deadline-allowlist-dry.mjs --baseline <old.json> --json <new.json>`.
  Expected: `lost` lists only boards that rules 5–7 legitimately now reject (each named with its reason in the run
  log; the design predicts 0 window boards lost), `boardsByForm.by` ≈ 124 (±live drift), window ≈ 195.
- [ ] **Step 3:** Read every `gained` rule sentence by eye. Any false allow → add it verbatim as a failing `noBy`
  fixture, back to Task 2. Record "N read, 0 false allows" in the run log.
- [ ] **Step 4:** `rm -rf .next && npx next build` → success. Dev (`dxoyxjxcfbgygvjvrrfk`): background
  `npx next start -p <fresh port>` with `CRON_SECRET`, call `/api/universe` then `/api/scan`, then
  `node scripts/gates/verify-edges.mjs` → PASS. Stop the server.
- [ ] **Step 5:** Commit `feat(scripts): dry scan reports rule form and verdict changes vs a baseline`.

### Task 4: Docs

**Files:**
- Modify: `CONTEXT.md`, `notes/2026-12-deadline-by-rule-design-review.md` (expected-effect numbers → measured)

- [ ] **Step 1:** CONTEXT: add **D36** (the `by` rule + splitter fix + whole-description checks + owner decisions,
  link to the design); D33 row unchanged; Known debt: replace "deadline boards without an allow-listed window (233
  of 411 live) stay `deadline_unverified`" with the measured remaining classes (two-Yes-path, condition-first,
  state verbs, over-strict rejects, on-or-before). Keep `CONTEXT.md` ≤ 200 lines (audit cap; it is 201 now: trim an
  obsolete line to stay at or under 200).
- [ ] **Step 2:** `wc -l CONTEXT.md` ≤ 200; `npm test` PASS.
- [ ] **Step 3:** Commit `docs: D36 deadline "by" rule in CONTEXT; measured effect`.
- [ ] **Step 4:** Ask the owner before pushing; the PR body carries the dry-scan report (lost/gained counts, by-eye
  read result, dev gate output).
