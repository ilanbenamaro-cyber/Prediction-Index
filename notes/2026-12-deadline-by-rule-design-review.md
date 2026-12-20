# Deadline "by" rule: design (review)

The owner picked approach A and **approved this design on 2026-12-08**. It extends the D33 allow-list. D33 itself stays as it is.
Survey data and scripts are in the side-session notes, `deadline-boards-survey-2026-12-08.md`: `failing.json`,
`classify.mjs`, `analyze.mjs`, and the prototype `proto-by.mjs` + `proto-by-allowed.json`. All of it is read-only,
gamma only, with no DB.

## Why

Under D33, 241 of 428 live deadline boards (2026-12-08 17:30Z) stay `deadline_unverified`, so none of their edges
can count as tradable. Most of them are not ambiguous. Their rules simply say "Yes if X happens **by** <date>"
without the "between market creation and …" window that D33 requires. This design says when such a "by" rule still
proves nesting from the text alone. It also fixes a sentence-splitter bug that hides boards D33 would already allow.

Honest payoff: right now only 1 deadline edge exists across all 428 boards (Arena: already verified, net −0.16).
Unlocking boards adds about 0 tradable edges today. The value is catching edges on these boards when they appear.

## Survey: why the 241 fail (first failing check per board)

| Class | Boards | Live example |
|---|---|---|
| Bare `by <END>`, no start | 182 | "Axiom officially launches a token by 11:59 PM ET on the date specified in the title" (token launch 88, IPO 7, announce 16, other one-off events 62, state-like 9) |
| Splitter cuts after "U.S." / "J.D." / "H.W." | 18 | "Marco Rubio ceases to be U.S." (the window is in the lost half) |
| Two `Yes if` sentences | 14 | resignation-announced template + "if … formally ceases to hold … without a qualifying announcement" fallback |
| Condition first | 5 | "If Kim Jong Un visits China between market creation and the specified date …, this market will resolve to "Yes"" |
| Reject marker fires | 17 | correct: ceasefire "remains continuously", Cloudflare "as of", "7-day moving average"; over-strict: "Supplement No. 4", "not solely due to weather" |
| Other | 5 | "on or before the listed date" ×2, written start (Trump impeachment), "specified calendar day", "on July 2, 1937" |

## Goals / non-goals / anti-goals

- Goal: a deadline pair whose rules say "Yes if <one-off event> by <the leg's own date>" is verified, and every
  other D33 safeguard still applies.
- Goal: fix the splitter so abbreviations with initials ("U.S.", "J.D.", "H.W.") don't end a sentence.
- Non-goals (stay gated, possible later designs): two-`Yes`-path boards (14), condition-first sentences (5),
  over-strict reject words (≈4), "on or before" (2), state verbs ("ceases", "leaves", "takes effect"),
  comparison wording in the rules ("at least one Roadster").
- Anti-goal: one "guaranteed" deadline edge that can lose. Losing coverage is acceptable. A false allow is not.

## Why a "by" rule can prove nesting

`sameRules` already requires every leg's rules to be identical except for dates. When the condition is a **one-off
event** ("launches a token", "completes an IPO", "is arrested"), an event that happened by date₁ has also happened by
date₂ > date₁. So the early leg's YES implies the late leg's YES: the pair nests. The rules state no start. Whatever
start the resolver assumes is the same text for both legs. The one thing that could differ is an implied "since
market creation" start, and the unchanged D33 creation check (both legs created within 10 min) closes that.

The owner's earlier concern (D33 non-goal) was that "by" with a **state** ("ceases to exercise control by") can be read
as a check on the date itself. So the rule accepts only a named list of event verbs and rejects state verbs, reject-first.

## The rule

A deadline structure gets `rulesWindow: true` (meaning "the rules prove nesting") if every leg passes **either** the
existing D33 window form **or** the new `by` form below, all legs pass the **same** form, and no question has
above/below words (unchanged). Per pair, `deadlinePairVerified` is unchanged (10-min symmetric creation span).

**Step 0: splitter fix (applies to both forms).** `SENTENCE_SPLIT` must not break after a single capital letter and a
period (`(?<!\b[A-Z]\.)`), and the abbreviation lookbehind must include the period. The current lookbehinds test
the character right before the space, which is ".", so they never fire. Prototype: 8 more boards pass the window
form and **0** of the 187 allowed today change verdict.

**The `by` form.** Every check runs on the leg's primary sentence (exactly one `resolve to "Yes" if`, unchanged) and
its paragraph:

1. All D33 paragraph checks still apply: `EXTERNAL_RULES_RE`, `RULES_REJECT_RE`, `CONDITION_REJECT_RE` (quoted "No"
   stripped), and `ON_DATE_RE` outside the matched END.
2. The sentence has no D33 window match, and has **exactly one** `by <END>`. `<END>` uses the same forms as D33's
   `W_END`: "[11:59 PM <tz> on ]the specified/listed/stated date", "… the date specified in the title/question", or a
   written date. "by President Trump" or "by law enforcement" don't count as `by <END>`.
3. Outside that `by <END>` phrase, the sentence has
   - **no start word**: between, from, since, after, following, starting, beginning, before, prior to;
   - **no comparison word**: above, below, greater/less than, more than, at least/most, or more/less,
     higher/lower than, equal to;
   - **no state verb**: cease(s), leave(s)/left, dissolved, in effect, takes effect, unable, reinstated, scheduled,
     recognize(s), end(s), fall(s), has/have been, become(s), is out, is ranked, control(s), is in office;
   - **at least one event verb** from the allow-list: launches / is launched, completes, announces / is announced,
     releases / is released, is made available, makes … available, signs, is reached, withdraws, performs, grants,
     is declared, is called, agrees, commits, is passed, is sentenced, is convicted, enters, is arrested / detained,
     delivers / has delivered, occurs, scores, pleads guilty, awards, is activated, adds, arrives, departs, is sworn
     in, confirms / is confirmed, designates, publishes, issues, files, submits, takes a qualifying (action), is
     traded, is impeached.
4. A written END must be the leg's own deadline (`endOk`, unchanged).
5. **No state copula** in the condition (builder check, designer's call): outside `by <END>`, any `is|are|was|were|be|
   being` followed by a word that is not an allow-listed participle (made, launched, announced, released, reached,
   declared, called, passed, sentenced, convicted, arrested, detained, confirmed, activated, sworn, traded, impeached)
   rejects. This catches state wording the reject list doesn't name ("is CEO", "is available", "is a member").
   The content of an announcement ("announces that he is running…", "announces that it will file…") is excluded from
   this check, because the event is the announcement itself. Live cost: 0 boards.
6. **Persistence words anywhere** (builder check, designer's call): for the `by` form, `RULES_REJECT_RE` runs on the
   **whole description**, not just the primary paragraph. A bare "by" has no "at any point between" wording to make a
   later condition momentary. Live cost: 14 boards ("remain open until…", "at the time of the filing", "as of market
   creation").
   **Owner decision (2026-12-08):** "must be" requirements in other paragraphs ("The token must be actively and
   publicly transferable and tradable") are **qualifiers of the event**: they define what counts as the event at the
   moment it happens, so they don't gate the board (108 of the 138 boards carry one).
7. **Exactly one `resolve to "Yes" if` occurrence in the whole description** (builder check, designer's call; both
   forms): count occurrences, not sentences, so the fixed splitter can't merge two Yes paths into one hit. Live cost: 0
   window boards (Arena still passes).

**Owner decision (2026-12-08): keep the borderline verbs** "makes … available" / "is made available", "is traded",
"arrives" / "departs". In each live sentence the verb describes something that happens once and stays done.
`noWindow.coinbase` therefore flips to allowed.

## Measured effect (live 2026-12-08, 16740 events; `scripts/dry/deadline-allowlist-dry.mjs` against origin/main as baseline)

- Verified boards 187 → 299 of 428: window 184 / `by` 115 / none 129. Pairs verified 522 → 900. Boards with a verified
  pair 169 → 240.
- 11 previously verified window boards were lost, all to the No-override check: 6 genuine override / timing clauses
  (Hegseth, Zelenskyy–Putin, US anti-cartel, HLE-Diamond, UK election, Bab el-Mandeb) and 5 "no"-word false positives
  (Bolsonaro, Israeli election, US–China AI, P vs NP, P vs BQP). 123 boards gained (115 `by`, 8 window); every gained
  rule sentence was read by eye, no false allow found.
- `by` is 115, not the prototype's 124: the "and" reject −1, the IPO No-override −7, dropping the "If no" exemption −1.
- Dry edges 0; dev gates PASS (scan 17 edges / 7 tradable; `verify-edges` PASS). Tradable edges gained today: about 0.
- Still gated (129): two-Yes-path boards, condition-first sentences, state verbs, over-strict "no"-word rejects,
  IPO "acquired → immediately No" boards, "on or before". Parked minors: void / 50-50 / "resolves negatively"
  override wordings are not detected.

## Rulings during build

- Owner, 2026-12-08: approach A; "must be" paragraphs are event qualifiers; borderline verbs ("available") kept.
- No-override check, both forms: a "No" clause in any non-primary sentence rejects, unless the sentence is exactly the
  default `Otherwise, <this market|the market|it> will resolve to "No".` (quote and period variants only). This
  tightens D33's window path.
- `by` form rejects `and` in the condition before the `by <END>` phrase, and `until|through|during|while|stays|keeps`
  anywhere after it.
- Text after `by <END>` must match a tail allow-list.
- Splitter keeps initials; exactly one `resolve to "Yes" if` per description.
- Final review F1: the No-outcome check also runs on the primary sentence, on its text after the `Yes if` match.
- Final review F2: `50-50|50/50|resolv* (as) invalid|void|negatively|refund*` is an override in both forms (bare "invalid" is not).
- Final review F3 (`by` form): `on <date>` (incl. "on the date specified in the title") and persistence up to a date
  rejected in every sentence outside the `by <END>` phrase and the default "Otherwise … No" line. Live cost 0 each.
- R-A (owner, 2026-12-08: outcome-token arm only): a resolution sentence (any sentence naming resolution; the primary minus its "Yes if" phrase, before and after) with a non-Yes token (no/50/fifty/%/void/invalid/refund/cancel/annul/N/A/unknown/tie/equal/split/negativ) rejects, both forms, the default line excepted; conditional-word arm measured +68 boards, not adopted. Live cost 12 window boards.
- R-B: point-in-time `on|at the close/end/start of <date>` (by form: every sentence; window form: only this, on the primary paragraph) and by-form-only persistence-to-a-date also match abbreviated months, `12/31/2026`, `2026-12-31` (reject-only date forms; accepted ENDs unchanged). Live cost 0.
- Round 3 (review of d1abc43): a quoted "No" or fifty-fifty (`fifty`, `50-50`/`50:50`/`50/50`) rejects in any sentence, resolution word or not; more tokens in resolution sentences (zero, 0, 0.5/.5, half, draw, null*, worthless, n.a., "not resolve to Yes"). Live cost 0.

## Where it lives (builder's calls, stated)

- `core/edges/structure.js`: fix `SENTENCE_SPLIT`. `deadlineWindowEnd(description)` returns the END for either form.
  Add the pure export `deadlineRulesForm(description) → 'window' | 'by' | null` for reports and tests. `tryDeadline`
  requires one form across all legs. `rulesWindow` keeps its name and type, so the universe, `detect.js`,
  `edge.schema.json` and the `verify-edges` recompute don't change. The verdict is still a stored boolean the gate
  replays.
- No stored field records which form verified a board (YAGNI: no reader needs it). The dry script reports it.
- `scripts/dry/deadline-allowlist-dry.mjs`: report boards per form, and take `--baseline <json>` to list boards whose
  verdict changed since a saved run (the "no board lost" check).
- `CONTEXT.md`: new decision **D36** (the `by` rule + splitter fix, link to this doc). Known debt: replace "233 of 411
  … stay gated" with the remaining classes above.

## Tests and proof

- Fixtures: add live wording, verbatim, to `test/fixtures/deadline-rules-live.json` under a `by` key. At least one
  board per event-verb family (token launch, IPO, announce, release / made available, arrested, sentenced,
  grants approval, publishes a rating action, takes a qualifying military action with a non-ET timezone), every
  live state-verb board (Cuba, Merz, Vox, Malaysian parliament, Social Security, UK social media ban),
  start-word cases (El Salvador "since", S&P "on or before"), comparison (Tesla Roadster "at least one", Bitcoin
  "greater than"), `by` count 0 and 2, a written END that differs from the leg's date, and the splitter cases
  (Rubio "U.S.", Vance "J.D.", Bush "H.W.", an "Inc." sentence).
- A pair test: a `by` board with legs created a day apart in either order → not verified (D33 creation rule).
- A mixed board (one leg window form, one leg `by` form) → not verified.
- Every existing **window-form** D33 fixture keeps its verdict. The bare-"by" fixtures (`noWindow.axiom`, `openaiIpo`,
  and the test "bare 'by' rules (live Axiom wording) → rulesWindow false") flip to allowed as this design intends;
  `noWindow.coinbase` flips too (owner kept the borderline verbs).
- Gates: `npm test`, `npx tsc --noEmit`, `rm -rf .next` + clean build, then the live dry scan with `--baseline`.
  The scan must show 0 boards lost, and every newly allowed sentence is read by eye; any false allow goes back to the
  tests as a failing case. Then on **dev** (`dxoyxjxcfbgygvjvrrfk`): `/api/universe` → `/api/scan` on a local
  `next start -p <fresh port>`, then `node scripts/gates/verify-edges.mjs` → PASS. Prod only after the owner names it.

## Left to the builder

The exact regex shapes, the order of checks inside `deadlineWindowEnd`, the fixture key names, and the dry script's
output format.
