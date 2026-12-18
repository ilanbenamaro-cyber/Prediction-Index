# Deadline-ladder calibration survey (time-CDF phase 2), 2026-12-18 — PARKED

**Decision (owner, 2026-12-18, D38):** phase 2 (calibration on deadline ladders, single-date signals, option A) is
parked. Under the D32 rules no deadline-leg bin can go live today, and the bins that can be measured show no
repeatable bias. Re-run this survey before reopening it.

## Question

Phase 2 of `docs/2026-12-time-cdf-design-active.md`: do deadline markets misprice "Yes" as the date runs out? The owner
picked **A, single dates**: a statistical (amber) signal on one leg, through the existing calibration pipeline
(signal → anchor → score), D32 rules unchanged. Before designing, the survey asks whether deadline legs can fill a
bin at all: a bin is live only with train n ≥ 200 (resolved before `splitDate` 2025-07-01) AND test n ≥ 200.

## Method

`node scripts/deadline-calibration-survey.mjs` (read-only; header has the usage).

- Samples: DEV `calibration_samples`, 191,975 rows in 39,253 events (prod holds 193,005; dev was used to keep egress
  off the over-quota org).
- The 22,304 events with ≥ 2 sampled markets were fetched from gamma (`/events?id=…&closed=true|false`, batches of
  20) and labelled with the product's own text-only rules. Closed legs are reopened in memory because the classifier
  serves open boards; text, dates and `createdAt` are untouched.
- Tiers: **proven** = `proveLadder` curve leg (D37); **rules-verified** = `classifyEventStructure` family `deadline`
  (D33/D36); **by-wording** = ≥ 2 questions of the event say "by"/"before" (noisy upper bound: it also catches
  "cut by 25 bps").
- Undercount: the 16,949 events with a single sampled market were not fetched.

## Result

| Tier | Events | Legs | Samples | Train (before 2025-07-01) | Bins passing 200 + 200 (category × band × horizon / band × horizon pooled) |
|---|---|---|---|---|---|
| Proven ladder | 56 | 129 | 276 | **0** | 0 of 57 / 0 of 32 |
| Rules-verified deadline | 166 | 676 | 1,374 | **0** | 0 of 115 / 0 of 36 |
| By-wording (upper bound) | 1,200 | 5,249 | 11,504 | 1,626 | 0 of 201 / 2 of 36 |

- The strict tiers have **no train half**: the earliest rules-verified leg was created 2025-02-06 and none closed
  before the split (older rules text doesn't match the current template). Under a fixed split they can never go live.
- The 2 passing loose bins (band 0–5%, categories pooled) are priced right on both halves:
  H1 train 407 price 0.011 / Yes 0.007, test 2,436 price 0.011 / Yes 0.006;
  H2 train 348 price 0.014 / Yes 0.014, test 1,971 price 0.014 / Yes 0.005.
  No repeatable bias where it can be measured.
- Largest proven-tier pooled bins (test only): 0–5% H1 n 89 (price 0.013, Yes 0.000), 0–5% H2 n 60 (0.014, 0.000).

## What would reopen it

- Strict-tier history after the split grows (re-run the survey; test-half counts above are the baseline). A train
  half needs either legs closed before the split (none exist) or a new split date, which is an owner knob (D32, D22).
- Counting legs by wording alone, or pooling deadline legs with today's bins, are the only faster routes; both weaken
  the false-discovery guard (≈ 12 false biases expected by chance across 216 bins) and were not adopted.
- Ladder legs that are ordinary Yes/No markets ≥ $10k are already eligible for today's calibration bins as single
  binaries; nothing in this decision changes that.
