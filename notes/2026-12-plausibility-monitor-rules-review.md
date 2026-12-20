# Plausibility monitor — rules for approval (2026-12-01)

**Status: review.** Nothing is built yet. You approve, change or cut each rule below. After that, the
work goes TDD on a branch, as the hard rules require (survey → prose rule → approval → implement).

**Why this report exists.** The original July report (8 signatures, distributions and thresholds) was lost
before the folder move. Only S5 (cron-clock) and S8 (stuck transition) survive by name, in
`notes/archive/workflows-2026-08/primer.md`. This report rebuilds the list from a fresh **read-only**
survey run on 2026-12-01:
`node scripts/dry/survey-plausibility.mjs [--prod] [--json]` (SELECT only, exit 0/1/2).

## What the survey found (prod `pcmdavms…`, 91 markets, 7 watched, 9,152 history rows, 231 ledger rows)

1. **A ~6-day degradation in September went unnoticed. It is the strongest case for this monitor.**
   - **2026-09-04 → 09-11:** 3 runs had 2/7 markets fail with `Gateway Timeout` (Supabase).
   - **2026-09-08 18:00:** run #72 started and never finished, so it left a `status='started'` orphan.
     This is the INC 7 hard-kill trace, working as designed.
   - **2026-09-09/18 → 09-14/02:** 7 ledger slots are missing entirely, and every watched market lost
     8–10 history slots.
   - Nothing alerted. The ledger recorded it all, but nobody reads the ledger.
2. **One stuck transition (S8):** `nba-lebron-james-next-team` has `markets` = resolved, but its
   latest snapshot is OPEN (2026-07-27). It is browse-only and not watched.
3. **Stored browse records are old but never served as they are.** 51 OPEN browse records are 82–152
   days old and use methodology 1.7.0–1.12.0. They carry 343 exact-0.5 CLOB legs and 46 midpoint legs
   without a two-sided book, all from before the guards. They are safe because any OPEN record past its
   15-min TTL is RECOMPUTED on serve (`decide-cache-action.mjs`). The 37 RESOLVED records, which are
   served forever, have **zero** such legs.
4. **Watched data is clean today.**
   - 3 watched OPEN markets: methodology 1.14.0, newest cron row 4.7h old.
   - Zero fabricated or witness-less legs.
   - Spreads are p50 0.002 and max 0.024.
   - Binary p + p_no is always 1.
   - No served probability is outside [0,1].
5. **Backfilled history has large daily swings that cron rows never show.**
   - Cron rows: slot-to-slot |Δ| has p99 0.12 and max 0.34.
   - Backfill rows: max 0.94. `which-party-will-win-the-senate-in-2026` flips 0.5 ↔ 1.0 day after day
     in May.
   - This looks like a `prices-history` artifact and is **not** in scope for these rules. I flag it below
     as a separate investigation.
6. **Dev has no cron** (0 ledger rows, newest history 3,330h old). Every clock and ledger rule applies to
   **prod only**.

## Proposed rules

Each rule has: a signature, a scope, a threshold grounded in the survey, and a severity.
- **Severity:** `RED` = the served number or the pipeline is wrong now. `AMBER` = degrading, or fix
  within days. `INFO` = census only, never alerts.
- **Scope:** every rule covers watched markets plus the ledger, unless the rule says otherwise. Browse
  records are cache, and serve-time recompute already protects them.

### Pipeline health (prod only)

**R1 — Ledger heartbeat (the META-signature).** `RED` if the newest genuine `cron_runs` row is more than
**14h** old.
- Reason: slots are 02 and 18 UTC, so the longest gap is 16h minus the run time. 14h measured from the
  previous start fires about 2h after a missed slot (runs take p99 16s and max 32s).
- Also `RED` if the ledger has zero genuine rows. An empty ledger means the watcher itself is broken.
- The `run_date 1999-01-01` test row does not count.

**R2 — Missed slot.** `RED` for each expected 02/18 slot since the first genuine row that has no ledger
row. The survey found 7 historical misses (Sep 9–14).
- R2 reports only slots from the last **72h**. Older misses are history.

**R3 — Orphaned run (INC 7).** `AMBER` for a `status='started'` row older than **10 min** (≥2×
`maxDuration`; observed p99 is 16s).
- Escalates to `RED` if that slot's history rows are also missing. This is the false-orphan check: if the
  snapshots landed, only the ledger update failed.
- Survey: 1 hit, #72.

**R4 — Truncated or partially failed run.** `AMBER` for `status='truncated'`, or `failed > 0` in any run
in the last 72h. The rule lists `failures[]`.
- Escalates to `RED` if the same market fails in **3 consecutive** runs.
- Survey: 3 runs in September, all `Gateway Timeout`, none consecutive per market.

**R5 — Backfill stuck (INC 6).** `AMBER` if a watched market's `backfill_status` is `failed` or `pending`
across **4 consecutive** cron runs (2 days).
- Survey: 0 hits. All 86 markets are `done`; 5 browse markets are null, meaning never attempted.

**R16 — Calibration refresh heartbeat (added 2026-12-18, PR 1.6; prod only).** `RED` when the latest
`calibration_bins.built_at` OR the newest `calibration_markets.processed_at` is more than **30h** old, when
there is no bins row, or when the monitor could not load either value.
- Reason: the refresh runs daily at 03:30 UTC, so 30h fires about 6h after one missed run. The refresh stalled
  for 7 days (2026-12-10 → 12-17) while every gate stayed green (DQ P0-4).
- Same rule and threshold as `verify-calibration`'s age check (`lib/calibration-age.mjs`), so the two gates agree.

### Freshness and lifecycle

**R6 — S5 cron-clock (watched-since gate).** `RED` for a watched, non-resolved market whose newest cron
history row is more than **20h** old.
- The age counts from `max(newest row, watched-since)`, so a market added an hour ago is not flagged.
- Survey: all 3 at 4.7h.
- Coverage view: `AMBER` if more than 2 slots are missing in the trailing 7 days, counting only slots
  after watched-since. The gate matters: `how-many-fed-rate-cuts` was re-watched on 09-01. Without the
  gate it shows 113 missing slots; with the gate it shows 10, all from the September outage.

**R7 — S8 stuck transition.** `RED` (watched) or `AMBER` (browse) when `markets.resolution_status` and
`market_latest.lifecycle_state` disagree.
- The check is a single same-database join.
- Survey: 1 browse hit (LeBron), 0 watched.

**R8 — Watched OPEN past its end date.** `AMBER` for a watched market still OPEN more than **3 days**
after its stated end date (`config.resolves`). That can mean UMA is lagging, or the market is stuck.
- Survey: 0 on prod. On dev it flags 2, but dev has no cron and is stale by design.

### Value plausibility (the watched latest record)

**R9 — Fabrication residue.** `RED` for any leg whose `midpoint_source` is `clob_midpoint` or
`last_trade` and whose midpoint is exactly 0.5 when it either:
- has no two-sided book (midpoint), or
- was stored before methodology 1.12.0 (last trade).

The witness, not the value, is the test (D5). A real 0.5 with a live book is fine.
- Survey: 0 watched. The 343 browse legs are `INFO` only.

**R10 — Witness violation.** `RED` for a `clob_midpoint` leg whose book is not two-sided
(`bid > 0`, `ask < 1`, `ask ≥ bid`).
- Survey: 0 watched, 46 browse (`INFO`).

**R11 — Range and identity.** `RED` for any served probability that is non-finite or outside [0,1]. A
missing key is fine: D15 omits keys by design, and the first survey pass wrongly counted 88 of those. A
binary whose |p + p_no − 1| > 1e-6 is also `RED`.
- Survey: 0.

**R12 — De-vig on an implausible sum.** `RED` when a categorical board was de-vigged but its raw sum is
outside **[0.8, 1.2]**.
- Survey: de-vigged OPEN boards have a median of 0.999 and p90 of 1.029. 6 browse boards fall outside
  (0.08 to 12) and are all on old methodology. Those are exactly the boards the exclusivity guard (D13)
  should now send to raw display.

**R13 — Wide "live" book.** `AMBER` when a watched leg is priced off a midpoint whose spread is more
than **0.25**. A midpoint over a 0.003/0.278 book is a guess, not an observation.
- Survey: watched max 0.024. Across all OPEN legs, 15 are over 0.25 and 6 are over 0.5.
- Detection only. Changing the pricing would need its own methodology increment.

**R14 — Implausible jump (cron series only).** `AMBER` when the slot-to-slot |Δ| of a watched cron
series is more than **0.30** within 24h, with the same lead outcome and transition rows excluded.
- Survey: cron p99 is 0.12, max 0.34, and 14 of 5,687 moves exceed 0.30.
- Some will be real news, so the rule flags but never suppresses.

**R15 — Frozen feed.** `AMBER` when a watched OPEN market's value is identical for more than **6
consecutive** cron slots (3 days).
- Survey: OPEN watched markets have a longest run of 3. Resolved markets reach 7, which is expected, so
  they are excluded.

## Design choices that need your call

1. **Delivery.** I recommend a read-only `scripts/gates/verify-plausibility.mjs` gate using the D19 exit
   contract (0 = all clear, 1 = any RED, 2 = not run). It covers the pure rule functions in `lib/` with
   hermetic tests, and you run it by hand or on a schedule.
   - The alternative is to run it inside the cron handler and write the results to the ledger. That
     alerts automatically, but it puts monitor code on the write path and adds a migration.
   - My suggestion: ship the gate first, then decide.
2. **Alert channel.** A RED needs to reach a person, or September repeats. The options are a daily email
   via the existing `email.js`, or a GitHub Actions scheduled run that fails loudly.
3. **Thresholds.** The numbers above come from one survey of 7 watched markets. Re-survey once more
   markets are watched (D14 has the same caveat).

## Out of scope (separate follow-ups)

- **Backfill oscillation** (finding 5). Investigate the `prices-history` 0.5 ↔ 1.0 flips before trusting
  pre-watch history in narration.
- **LeBron stuck transition** (finding 2). Remediating it is an operator action on prod (dry-run first).
