# Deadline allow-list — design (review)

Owner picked approach A on 2026-12-07. Survey data and scripts: side-session notes
`deadline-allowlist-survey-2026-12-07.md` (411 live deadline boards, 16,638 open events, read-only).

## Why

Every deadline-family edge is untradable with reason `deadline_unverified` (D28), because the wording of the
question can't show that the deadlines nest. That leaves most of the Opportunities home page empty. A deadline
basket (YES on the later deadline, NO on the earlier one) pays $1 in every outcome only if **anything that makes
the early leg YES also makes the late leg YES**. This design says when the text proves that.

## What the survey found

1. The question text does not decide whether the deadlines nest. The resolution rules do. "Erdoğan out by" and "be
   ranked #1 by" sound like one-moment checks, but their rules say "for any period of time / at any point between
   market creation and the specified date", so they are cumulative.
2. Most rules count only events **after the market was created**. In 249 of 411 boards the legs were created at
   different times. If the later-deadline leg was created later, an event in the gap makes the early leg YES (our
   NO loses) and doesn't count for the late leg (our YES loses). So nesting has to be checked **per pair**, not
   just per board.

## Goals / non-goals / anti-goals

- Goal: deadline edges become tradable only when the rules text explicitly defines a growing time window and the
  pair's creation times cannot open a gap.
- Non-goal: covering every cumulative board. Bare "by <date>" rules (about 150 boards: "launches a token by",
  "IPO by") stay gated: "by" with a state ("ceases to exercise control by") can be read point-in-time.
- Anti-goal: a single "guaranteed" deadline edge that can lose. Coverage loss is acceptable; a false allow is not.

## The rule (approach A)

The rule is **text-only and reject-first**, like D29. A deadline pair (YES on leg j, NO on leg i, where j's
deadline is later) is **verified** only if every check below passes:

> **Revised after the final review (2026-12-07):** written start dates are no longer accepted (tranche risk); the
> primary paragraph is also rejected on negated / universal / aggregate / last-value words, on "on <date>" outside
> the matched window END, and on "full rules" / "conditions listed below"; a written END must equal the leg's own
> deadline; and creation order is **symmetric** (both legs within 10 min of each other), because rules can anchor
> on the state "at market creation" (live Lebanon board). Reject markers apply to the primary sentence's paragraph.

1. **Rules window (per board, all legs).** Each leg's `description` has exactly one *primary sentence*, a sentence
   containing `resolve to "Yes" if` (straight or curly quotes, optional "immediately"). That sentence must contain
   an explicit window:
   - `between <START> and <END>`, or `from <START> until|to|through <END>`
   - `<START>` = market creation in its observed forms ("market creation", "the creation of this market", "this
     market's creation") or a written-out date ("July 24, 2025")
   - `<END>` = "the specified/listed/stated date", "the date specified in the title", or a written-out date,
     optionally preceded by "11:59 PM <tz> on"
2. **Reject markers** in the primary sentence override the window: `as of`, `remain(s)`, `still`, `continu*`,
   `at the time of`, `closing price/value`, `on the specified/listed date` (not as part of an `<END>` form).
   Observed: the ceasefire "remains continuously in effect", the Cloudflare/Discord "as of the time it is marked
   Resolved", and the rating-action boards.
3. **Question defence.** If any leg's question has comparison words (`above`, `below`, `at least`, `more than`,
   … the existing `ABOVE_RE`/`BELOW_RE`), the pair is not verified. These are the "be above $X by" forms D28 names.
4. **Creation order (per pair).** Every leg's creation interval = [min, max] of gamma `createdAt` and `startDate`.
   The pair is verified only if `createdMax(j) ≤ createdMin(i) + 10 min`. If either field is missing or
   unparseable, the pair is not verified. The 10 minutes covers legs made in one batch (they differ by seconds,
   in no fixed order). The remaining risk: the event happens in those ≤ 10 minutes *and* the early leg is still
   trading when we scan.

An unverified pair keeps `tradable: false` with reason `deadline_unverified`, which keeps the same precedence slot as
today. A verified pair falls through to `below_min_order` / `net_not_positive` like any other family.

## Where it lives (builder's calls, stated)

- `lib/ingest/poller.mjs`: add `createdAt` and `startDate` to `MARKET_KEYS` (multi-leg events only). The cost is
  two short strings per leg in the universe.
- `core/edges/structure.js`: new pure exports `deadlineRulesWindow(description) → boolean` and `legCreatedRange(m)
  → {lo, hi} | null`. A deadline structure gains `rulesWindow: boolean`; each deadline leg gains `createdLo` /
  `createdHi` (ms, or null). Threshold and exclusive structures are unchanged.
- `core/edges/detect.js`: `reasonOf` uses a per-pair `deadlineVerified`. Every deadline edge stores
  `deadlineVerified: boolean`, which is added to `edge.schema.json` as optional and present on deadline edges only.
  The edge id and books hash don't change.
- `lib/verify-edges-checks.mjs`: `expectedReason` / `expTradable` read `deadlineVerified`. When the event's structure
  is in the decoded universe, the gate also re-runs the pair check on the stored `rulesWindow` flag and creation
  times and fails if they disagree (the universe holds no rules text, so the wording verdict itself is proven by
  the tests and the live dry scan, not by the gate). A deadline edge with no `deadlineVerified` is treated as unverified, so rows written
  before this change still pass.
- The UI shows nothing new. Verified deadline edges appear like any other guaranteed edge.

## Tests and proof

- Fixtures use the **live wording** of every observed family: window ("between market creation and the specified
  date", "from the creation of this market until 11:59 PM ET on the date specified in the title", a fixed-date
  start, "at any point / for any period of time / on any trading day / for any single date"), bare "by" (rejected),
  every reject marker seen live, the two-"Yes"-sentence Arena rules, a preamble before the primary sentence, and the
  creation-order cases (same batch, late leg created later, late leg created earlier, missing fields).
- Gates: `npm test`, `npx tsc --noEmit`, a clean build, then a live dry scan (read-only gamma + books, no DB)
  reporting boards/pairs verified and edges that become tradable, then `/api/universe` → `/api/scan` on dev
  and `node scripts/gates/verify-edges.mjs`.

Expected from the prototype: about 165 boards / 478 of 581 pairs verified. Today that makes 1 live edge tradable
(Iranian diplomat, net about $0.16).
