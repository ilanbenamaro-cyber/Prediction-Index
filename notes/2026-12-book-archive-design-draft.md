# Book archive: per-minute top-5 levels to object storage — design (2026-12-19)

Status: **draft, decision-ready, nothing built.** Plan PR 6.5 (a). Deferred by the plan's ruling on alerts, API and
venues (design notes only this round). Closes nothing yet: the product audit's "archive raw books" item stays open by
decision until the owner picks a storage account (owner queue O7) and clears the data-terms question (O5).

## 1. Why

- The scan already pulls `/books` for every structured token once a minute, hashes the books an edge touched
  (`booksSha256`) and then throws the rest away. Neither Polymarket nor any public endpoint backfills order books, and
  `prices-history` is daily only (Gotcha 10). Every minute not archived is gone for good.
- **What it unlocks:**
  1. **Decay re-scoring** (data audit P1-7a, deferred in plan 4.5): re-score every counted signal at the books
     +5 min and +1 h after it opened, so the record shows what a user who saw the row a minute later could fill.
  2. **Depth history** (data audit P1-9): spread, depth within ±1¢/±5¢ and imbalance series per token; regime alerts
     later.
  3. **Replay:** anyone can rebuild the book behind any edge we ever published, not only the levels the edge touched.
  4. **Backtests** of new classifier or calibration rules against books we actually saw, before they ship.
- **Non-goals:** full-depth books, trade tape, websocket ingest (plan "not now" list), serving raw ticks to anyone
  outside the product (see §8).

## 2. Measured inputs (2026-12-19/20, read-only)

All numbers below come from one read of the prod universe (read-only client, `readUniverse`, universe refreshed
2026-12-20 02:16 UTC) and live CLOB `POST /books` calls with our User-Agent. Nothing was written anywhere.

| Measure | Value |
|---|---|
| Structures in the universe | 3,385 |
| Legs (YES/NO token pairs) | 34,767 |
| Tokens the edge scan books every minute | 69,534 |
| Extra tokens from calibration candidates (410 candidates) | 552 (union 70,086) |
| `/books` response, 500 tokens, full depth | 1.86 MB JSON, 0.32 MB gzip, ~0.7 s |
| Average levels per book, full depth (same 500-token batch) | 103 |
| Random 1,500-token sample: empty / one-sided books | 4.2% / 31.4% |
| Top-5 record as compact JSON (`token, ts, 5 bids, 5 asks`) | mean 224 B, p50 221 B, p90 281 B |
| Top-5 changed between two snapshots 60 s apart | 35.4% of tokens |
| YES book is the exact mirror of the NO book (price → 1 − price, same sizes, full depth) | 250 of 250 random legs |

Two findings matter for the design:

- **Archive the YES token only.** On every sampled leg the NO book was the YES book mirrored. The NO top-5 is
  recoverable exactly, so storing both doubles the bill for no information. This halves every number below. (A
  side note for a later perf PR: the scan itself could book one token per leg on the same evidence. Needs a wider
  sample over time before anyone relies on it.)
- **Most rows repeat.** About two-thirds of top-5 snapshots are identical to the previous minute's. Columnar files
  sorted by token then time compress those runs to almost nothing.

### Compression proxy

No Parquet writer is installed locally, so Parquet size is estimated with a columnar binary layout (token as a
dictionary index, timestamp int64, 20 price slots as uint16 in 0.0001 units, 20 size slots as float64, one column
per slot, rows sorted by token then time) compressed per column with gzip and zstd. Parquet's dictionary, RLE and
zstd page compression should do at least this well; a spike must confirm (§9, open question 1).

| Sample | Rows | Compressed (columnar, gzip) | Per row |
|---|---|---|---|
| One snapshot, 1,500 tokens | 1,500 | 107.5 KB | 72 B (dominated by 1,500 distinct 77-digit token ids) |
| Two snapshots 60 s apart | 3,000 | 131.3 KB | 44 B average |
| Marginal cost of the second snapshot | 1,500 | 23.8 KB | **16 B** |

In a day-long file each token id is stored once against 1,440 rows, so the steady state sits near the marginal
figure. Planning range: **16 B/row (likely) to 44 B/row (conservative)**. zstd matched gzip within 6% on this data.

## 3. Volume estimate

Assumptions: YES token only; universe size as measured (35,043 legs incl. calibration candidates, rounded to 35,000);
one row per token per minute (1,440 a day) whether or not it changed; a universe that grows will scale linearly.

| | Per day | Per 30 days | Per year |
|---|---|---|---|
| Rows | 50.4 M | 1.51 B | 18.4 B |
| Raw compact JSON (224 B/row) | 11.3 GB | 339 GB | 4.1 TB |
| Parquet, likely (16 B/row) | 0.81 GB | 24 GB | 0.30 TB |
| Parquet, conservative (44 B/row) | 2.2 GB | 67 GB | 0.81 TB |

Writing only rows that changed (35% of tokens per minute) cuts rows to ≈ 17.9 M/day and the per-minute upload size,
but barely moves the Parquet size, because unchanged runs already compress away. It does make a missed minute
ambiguous ("unchanged" vs "not polled"), so it needs a per-minute manifest of polled tokens. Recommendation: write
every row (simpler, unambiguous), let compression remove the repeats.

Per-minute write from the scan: ≈ 35,000 rows ≈ 7.8 MB raw JSON, ≈ 2.5 MB as zstd NDJSON (72 B/row single snapshot).

## 4. Storage options (list prices checked 2026-12-19)

| | Storage /GB-month | Writes | Reads / egress | New account? | Notes |
|---|---|---|---|---|---|
| **Cloudflare R2** Standard | $0.0185 (rises from $0.015 for new pay-as-you-go accounts from 2027-01-01) | $4.50 / M Class A; first 1 M/month free | $0.36 / M Class B; **egress free** | Yes (O7) | 10 GB-month free. Infrequent Access: $0.01/GB-month, $0.01/GB retrieval, 30-day minimum. S3-compatible API. |
| **AWS S3** Standard, us-east-1 | $0.023 (first 50 TB) | $0.005 / 1k PUT | $0.0004 / 1k GET; internet egress per GB **unverified** (only the 100 GB/month free allowance was confirmed) | Yes (O7) | Standard-IA $0.0125, Glacier Instant Retrieval $0.004 per GB-month (from the AWS price list published 2026-12-14). |
| **Vercel Blob** (iad1, Pro) | $0.023 | $5.00 / M advanced ops (uploads) | $0.40 / M simple ops; $0.05/GB blob data transfer, plus CDN charges | No new vendor; needs a store + token (O7) | Draws from the Pro monthly credit first. Figures from the docs' worked example (page updated 2026-12-16); the regional table itself was not readable. |
| **Supabase Storage** | Pro: 100 GB included, then $0.0213/GB (time unit not stated on the page) | — | Pro: 250 GB cached + 250 GB uncached egress included, then $0.03 / $0.09 per GB | Needs Supabase Pro (already O1) | Free plan: 1 GB, 50 MB max file. The org is already over its egress quota; this would add to the same bill. |

Sources: <https://developers.cloudflare.com/r2/pricing/>, <https://aws.amazon.com/s3/pricing/> plus the AWS price
list API offer file for S3 us-east-1, <https://vercel.com/docs/vercel-blob/usage-and-pricing>,
<https://supabase.com/pricing>. All read 2026-12-19. Re-check before signing up; prices move (R2's did this month).

### Cost at this volume

Conservative volume (2.2 GB/day, all kept at full resolution):

| | Stored after 12 months | Monthly bill at month 12 | Year-1 total (linear growth) | Writes/month (minute files) |
|---|---|---|---|---|
| R2 Standard | 0.81 TB | ≈ $15 | ≈ $90 | 43,200 → free tier |
| S3 Standard | 0.81 TB | ≈ $19 | ≈ $112 | ≈ $0.22 |
| Vercel Blob | 0.81 TB | ≈ $19 + reads | ≈ $112 + reads | ≈ $0.22 |
| Supabase (Pro) | 0.81 TB | ≈ $15 over the plan | ≈ $86 over the plan | — |

Storage is cheap at every vendor. The real differences are **egress** (backtests and any future desk export
download the data many times; R2 charges nothing, the others $0.05–0.09/GB) and **blast radius** (keeping the
archive off the Supabase project that already struggles with egress and timeouts).

## 5. Retention tiers

| Tier | What | Kept |
|---|---|---|
| T0 landing | Per-minute zstd NDJSON objects, one per scan | 7 days, deleted only after the hourly Parquet for that hour verifies (row count + per-file hash) |
| T1 hot | Hourly Parquet, partitioned `date=/hour=`, sorted by token then time | 180 days, Standard |
| T2 signal windows | Full-resolution rows for every token in any published edge or calibration signal, from 1 day before open to 1 day after close | Forever (this is what replay and the record need) |
| T3 cold | Everything else after 180 days, downsampled to 5-minute rows | Forever, Infrequent Access (≈ 1/5 the rows at less than half the price) |

With T3 the long-run growth after month 6 drops to roughly a fifth, so year-1 storage stays near the 12-month figure
above and later years cost a few dollars a month.

## 6. Write path

1. **In the scan, after the edge write, best effort.** The books are already in memory. Serialize the YES top-5
   rows (plus a header: scan time, universe version, polled-token count) as zstd NDJSON and PUT one object
   (≈ 2.5 MB). Its own timeout (a few seconds); on failure log `archive_gap` with the minute and move on. **The
   archive must never fail, delay past budget, or change the result of a scan.** Scan P95 is 16 s against a 60 s
   cadence, so there is headroom, but this is measured before turning on (gate below).
2. **Hourly compaction off Vercel.** A scheduled job reads the hour's 60 objects, writes one Parquet file (zstd),
   verifies row counts, then marks the hour done. Candidates: a GitHub Actions cron running DuckDB (free minutes on
   a public repo, but needs the storage key as an Actions secret, O7), or a Vercel cron if a JS Parquet writer fits in
   memory (≈ 470 MB raw per hour, too close to the 2 GB limit to assume). Recommendation: Actions + DuckDB, to keep
   memory and runtime risk off the scan's platform.
3. **Gaps are data.** A per-day manifest lists minutes polled, minutes archived and gap reasons. `/api/health` adds an
   `archive` age; a missed hour is AMBER, a missed day RED. Loud, never silent (D20).
4. **Switch:** `flags.bookArchive` default off in `lib/flags.mjs`; turns on only once the storage credentials exist.

Gate before enabling on prod: scan P95 with the archive on stays within +3 s of the baseline over 24 h on dev
(dev has no cron, so a local loop of `/api/scan`), and one full day reassembles to 1,440 minutes or lists every gap.

## 7. Cheaper alternative if O7 is declined

Decay re-scoring alone does not need the archive. The scan could append, for each `opened` edge or signal only, the
touched books at +5 min and +1 h to a small table (about 700 edge events a day today, a few KB each). That closes
data-audit P1-7a inside Supabase with no new vendor, but gives no depth history, no replay of unpublished books and
no backtests. Recommended only as a fallback.

## 8. Terms and data use (owner, O5)

Polymarket's terms (effective 2026-08-11, read 2026-12-19) restrict automated collection of site data and bar
selling or redistributing data, raw or derived, to capital-markets firms or data distributors without written
consent; the product audit also notes an exclusive institutional distributor of Polymarket data. Archiving books we
already fetch for our own computation is a different act from redistributing them, but counsel should say where the
line is before the archive is built, and certainly before any of it is exposed outside the product. Default until
then: internal use only (record, research, replay inside the app).

## 9. Owner decisions and open questions

1. **Go / no-go and vendor.** Recommendation: **R2 Standard + Infrequent Access**, because egress is free and
   backtests and replay are read-heavy; storage cost is ≈ $15/month at the end of year 1 under conservative
   assumptions. Alternative with no new vendor: Vercel Blob (≈ $19/month plus $0.05/GB reads). Needs: an account, a
   bucket, a scoped write key for the scan and a separate key for compaction (O7).
2. **Counsel on §8** (O5) before build.
3. **Retention:** accept the T0–T3 tiers above, or keep everything at full resolution (+≈ $10–15/month per extra year).
4. **Open (engineering):** confirm the Parquet size with a one-hour spike (the 16–44 B/row range is a proxy); confirm
   the YES/NO mirror holds across a day and across fee-enabled and negRisk markets before archiving YES only; measure
   the scan's added latency.
