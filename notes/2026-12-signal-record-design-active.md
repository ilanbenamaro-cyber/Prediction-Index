# Signal record (edge screener phase 3) — design (2026-12-07)

Status: **approved by owner 2026-12-07.** Nothing here is built yet. Parent design:
`notes/2026-12-edge-screener-design-active.md` (§3 "Signal record", §4 scoring rule, §5 phase 3).

## 1. Intent

Quant desks will first ask: "what did you tell me to trade, and did it pay?" Phase 3 answers that. Every edge and
calibration signal we published as a trade gets scored once its markets resolve, and a track-record page shows the
results. The record must be impossible to cherry-pick (a fixed rule picks the moment we score at, never hindsight)
and re-checkable by anyone, the same way edges already re-hash to their stored books.

## 2. Goals, non-goals, anti-goals

- **Goals:** score every published signal automatically once it resolves; show hit rate, returns, open and void counts
  for guaranteed and statistical edges, kept separate; show whether the calibration bins held up; let anyone re-check
  every score with a read-only gate.
- **Non-goals (for now):** a public page (it stays behind the invite login, built so the read path could go public
  later without a rewrite); a desk API; a simulated portfolio dollar total; alerts.
- **Anti-goals (a failure even if it runs):** a headline dollar total that counts shared legs twice; scoring at a
  better price than the one we published; silently dropping losers, voids or uncounted signals; a score that changes
  without a trace; scoring before every leg has a final outcome; mixing or summing guaranteed and statistical results.

## 3. Owner decisions (2026-12-07)

| # | Decision |
|---|---|
| O1 | **What counts:** the headline record holds only signals that were **tradable and worth ≥ $1** (edges: `net ≥ 1`; calibration: `evPerShare × shares ≥ 1`, the same value the home page uses, `DUST_USD`) when published. |
| O2 | **Which moment is scored:** the **earliest logged event** (`opened` or `resized`, across the whole append-only log, re-openings included) at which the signal qualified under O1. Its price, size and fees are what we score. Never a later or better event. (This refines the parent design's "first `opened` event" rule. The insert-once anchors stay as they are and are still used for the "not counted" section.) |
| O3 | **Log tradable flips:** from now on, the scan writes a `resized` event whenever `tradable` flips, even if size and net barely moved. Flips that happened before this change left no event. Those signals stay "not counted" if no logged event qualifies, and the page says so. *Owner-approved O3, refined by controller ruling R10 to avoid event floods: only a move INTO counted (tradable and ≥ $1) vs the logged baseline is force-logged; transitions out of counted are not force-logged (see §9).* |
| O4 | **No headline dollar total.** Edges share legs, so summed P&L overstates. The headline shows counts, "paid ≥ promised", median return. Each row keeps its own dollar P&L. A realistic non-overlapping portfolio total is a possible later add-on. |
| O5 | **Page behind the invite login**, layout A from the mockup (summary cards first). |
| O7 | **Our own bugs are excluded visibly, never hidden.** If a logged edge later proves to come from a detection or classifier bug, an operator script (dry-run → owner OK → `--apply`) appends an `excluded` row with its reason. The card shows "n excluded (reason)", and the row stays listed with the P&L it would have had. It is not in the headline counts. |
| O8 | **Finality accepts either settlement path (owner, 2026-12-07, after a gamma survey):** a leg is final when `closed`, `umaResolutionStatus === 'resolved'` OR `resolutionStatus === 'resolved'`, and a clean 1/0 outcome. Survey of the last 1,000 closed markets: 739 settled by the automatic oracle path (`resolutionStatus` resolved, `umaResolutionStatus` empty), 261 by UMA. Both fields are stored in the hashed resolution record. Scoring only; the live lifecycle (D8) is unchanged. |
| O6 | **Approach A:** an hourly cron writes stored, insert-once scores; the page only reads them; a read-only gate replays them. |

## 4. Approaches considered (owner picked A)

- **A. Stored, insert-once scores (chosen).** An hourly bearer-authed cron `/api/score` finds signals not yet scored,
  asks gamma about their legs, and writes one score row once every leg has a final outcome. Each row stores the gamma
  resolution fields it used and their sha256. The page reads only these rows. `verify-scores` replays them. Fixed,
  checkable and current; costs one migration (applied by hand on dev and prod) and one more cron.
- **B. Compute on page load.** No migration, but slow (the anchor count only grows), and a score can change silently
  when gamma changes. Nothing is frozen, so it breaks the "can't be cherry-picked" promise.
- **C. Operator-run scoring script.** Same tables as A, no cron. Simpler, but the record goes stale between runs.

## 5. Scoring rules

**Qualifying event (O1 + O2).** For each signal id, read its events in `seq` order. The scored event is the first
`opened`/`resized` event whose payload has `tradable === true` and value ≥ `DUST_USD`. If none qualifies, the signal is
**not counted** (see §6).

**Resolution, per leg (O8).** A leg is *settled* when gamma reports `closed: true` and `umaResolutionStatus ===
'resolved'` or `resolutionStatus === 'resolved'`. It is *final* when settled with clean 1/0 outcome prices (`outcomeOf`
in `core/calibration/sample.js`, the one shared predicate). Gamma returns closed markets in an id lookup only with
`closed=true`; an id missing from that answer is treated as not closed.
- Not closed, or closed but not settled (proposed, disputed, pending): the signal stays **open**. A dispute is
  not a void.
- Settled, but outcome not a clean 1/0 (a 50/50 or any other split): the leg is **void**, so the signal
  is **void**. Shown with a count and its reason. Never dropped and never a win.
- Closed but not settled under either status (my call, builder check): stays **open**, but it is never parked silently. A signal with any leg closed
  for more than 7 days without a final outcome is counted as **awaiting resolution**: the count is shown by
  `verify-scores`, not on the page (R8: the page reads no gamma), which lists it (AMBER, not a failure). The builder measures first how often gamma returns such legs.
- A signal is scored only when **every** leg is final. Legs resolving at different times (deadline pairs) simply wait.

**Payout.** Per share, the sum over legs of 1 if that leg's bought side won, else 0. This is general across families:
a deadline pair can pay 2, an exclusive basket of n NO legs pays n if no outcome wins. Never assume the minimum payout.

**Edge P&L** (from the qualifying event's stored edge):
`cost = shares × perShareCost`, `fees = gross − net` (fees are not in `perShareCost`),
`paid = shares × payoutPerShare`, `pnl = paid − cost − fees`, `return = pnl / (cost + fees)`,
`promisedMet = payoutPerShare ≥ edge.payout` (the guaranteed minimum).

**Calibration P&L** (from the qualifying event's stored signal): single leg, the bought side `side`.
`cost = shares × perShareCost`, `fees = shares × perShareFee`, `paid = shares × (side won ? 1 : 0)`,
`pnl = paid − cost − fees`, `return = pnl / (cost + fees)`, `won = side won`.

**Rounding.** Same `r6` as the edge maths; the gate replays with the same functions (pure, in `core/`).

## 6. What the page shows (`/track-record`, layout A)

Nav gains **Track record** (phone bottom bar label "Record"). Sub-line: "Every signal we published as tradable (≥ $1),
scored at its first qualifying quote. Scored hourly · last <time>". Awaiting-resolution counts are shown by
`verify-scores`, not on the page (R8).

- **Guaranteed card (green):** scored n · paid ≥ promised (x / n) · median return · open · void · excluded (with
  reason, O7; shown only when > 0). A by-family line with
  counts only (no dollar totals, O4).
- **Statistical card (amber, "statistical, not guaranteed"):** scored n · won (x / n) · median return · open · void.
  Below it, **did the bins hold:** one row per bin that has resolved signals: the bin's predicted YES rate and interval
  from the bins version the signal was published under, against the observed YES rate of our resolved signals in that
  bin (with n). Empty bins aren't listed; with none resolved it says "Collecting". One row per (bins version, bin key), because the
  predicted rate belongs to the version the signal was published under (my call, builder check). Observed rate uses
  counted signals only, matching the headline.
- **Scored table:** resolved date, event (links to `/edge/[id]` or `/calibration/[marketId]`), type badge, shares, cost,
  paid, P&L, return, and a "verify" link (the stored resolution hash + the qualifying event's books hash). Void rows
  appear with their reason. Newest first, paged.
- **Not counted (collapsed):** logged signals that never qualified under O1. They're scored with the same rules at
  their insert-once anchor (first `opened`) and labelled hypothetical. Count shown; expanded list paged. Old signals
  whose tradable flip left no event (O3) are explained here, with no date: "Signals whose tradable flip or $1 crossing
  happened before this logging change went live left no event and are listed here." An anchor row of a signal that
  later qualified is history (not listed here). Exclusion is per signal: an anchor-basis exclusion carries to the
  qualified row.
- **Honesty:** zero-state "Collecting" everywhere a count is 0. Never a number not backed by a stored score row.

## 7. Storage (migration 0021)

One insert-once table, `signal_scores` (names are the builder's call):
`id bigserial`, `kind` ('edge' | 'calibration'), `signal_id`, `basis` ('qualified' | 'anchor', for "not counted"),
`event_seq` (the scored event), `status` ('scored' | 'void' | 'excluded'), `reason` (void or exclusion reason), `legs` jsonb (per leg: marketId, token,
side, closed, umaResolutionStatus, resolutionStatus, outcomes, outcomePrices, closedTime, won), `resolution_sha256` (canonical JSON of
`legs`), `shares`, `cost`, `fees`, `paid`, `pnl`, `return`, `promised_met` / `won`, `scored_at`, `supersedes` (null,
or the id of the row a correction replaces). Unique on (`kind`, `signal_id`, `basis`) where `supersedes is null`.
Deny-all RLS; `select, insert` for `service_role` only, with update/delete/truncate revoked from
`public, anon, authenticated, service_role` (gotchas 1–2), grants on the sequence, verified after apply on dev AND prod.
Open signals have no row; "open" counts come from qualifying events with no score.

**Corrections.** UMA very rarely reverses an outcome after we score. The gate flags any score whose stored resolution no
longer matches gamma. A correction is a new row with `supersedes` set, written only by an operator script
(dry-run → owner OK → `--apply`). Never an edit. The page shows the latest row and marks it "corrected". An **exclusion** (O7) uses the same mechanism: a superseding
row with `status = 'excluded'` and a reason, written by the same operator script, and it can be written before or after
the signal resolves (it keeps its would-be P&L once it resolves).

## 8. The scoring job

`/api/score`, `0 * * * *` (hourly), bearer-authed, added to the middleware exemption list (gotcha 8), 503 on an
aborted run. Each run:
1. Page through edge and calibration events (PostgREST 1,000-row cap, gotcha 13) to find each signal's qualifying event
   (and anchor for not-counted), minus signals already scored for that basis.
2. Batch the distinct leg market ids to gamma (`/markets` by id, User-Agent). The builder confirms first how gamma
   returns closed markets by id and how many ids per call it accepts.
3. Score signals whose legs are all final (pure `core/` functions), write rows insert-once, re-read to confirm
   (gotcha 7: `ignoreDuplicates` can silently no-op).
4. `/api/score` does not write `cron_runs` (same as `/api/scan` and `/api/universe`); a killed run is visible in Vercel
   logs and caught by verify-scores' 24 h unscored rule (R7).

Bounded per run (a cap on signals scored, the rest next hour) so it fits the function time limit.

## 9. Scan change (O3)

`lib/edges-diff.mjs isResized` also returns true when **the new state is counted (tradable and ≥ `DUST_USD`) and the
logged baseline is not**: a tradable flip into counted or a $1 crossing upward (otherwise a signal can grow from $0.90
to $1.10 without an event, show on the home page as tradable ≥ $1, and still land in "not counted", which would make
the page's sub-line false). Owner-approved O3, refined by controller ruling R10 to avoid event floods: transitions
OUT of counted are not force-logged (the 25% size / 0.005 net-per-share thresholds still apply). The baseline only
becomes counted when a counted event is logged, so each id logs at most one forced event per uncounted baseline; a
signal flickering around $1 or tradable cannot flood the log. Scoring needs only the earliest counted moment (O2),
which is still logged immediately. This applies to edges and calibration (both use it). `verify-edges` / `verify-calibration` assumptions about resize thresholds are updated to
match. Effective from deploy only.

## 10. Verification

- **Hermetic tests (TDD):** qualifying-event selection (incl. re-open, untradable-then-tradable, flip-logged, dust);
  per-leg finality (closed/UMA/clean); void vs open; payout across all three families incl. deadline paying 2 and
  exclusive paying n; edge and calibration P&L; resolution hash; page formatting incl. zero states; `isResized` flip.
- **`scripts/gates/verify-scores.mjs [--prod]` (read-only, D19 exit contract):** every score row re-fetched from gamma,
  re-hashed and replayed (mismatch = fail, printed); no score with any leg not final; no qualifying signal with all
  legs final left unscored for > 24 h (R7); no duplicate live rows; the scored event really is the earliest qualifying one;
  counts cross-checked with `count:'exact'`.
- **Done =** design approved → plan → TDD build → migration applied on dev → gate PASS on dev → PR with owner OK
  (D25) → migration on prod (owner names the action) → deploy → `verify-scores --prod` PASS against prod data.
- UI: Playwright/built-in-browser check at 1440×900 and 375×812, 0 console errors (hard rule).

## 11. Constraints and risks

- All D1–D32 still apply; no change to edge or calibration maths; the frozen SpaceX record is untouched.
- **Unknown size:** how many prod signals qualify under O1/O2 and how many have resolved was not measured (the
  read-only prod query was blocked by a permission check). Measure it read-only before planning the page's paging.
- Calibration is live only after its rollout; until statistical signals resolve, the statistical card is "Collecting".
- Deadline edges became tradable only after PR #26 (allow-list); older deadline anchors are "not counted".
- Not legal advice: a public track record of trade signals may carry regulatory duties. Review before going public.

## 12. Left to the builder

Table/column names; paging sizes; per-run caps; exact markup within D31 tokens; how the "verify" link presents the
hashes; test fixture design.
