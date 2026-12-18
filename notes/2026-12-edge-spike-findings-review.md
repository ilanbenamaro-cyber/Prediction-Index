# Edge screener phase 1 — feasibility spike findings (2026-12-01)

**Status: review.** Nothing in the product changed. This reports what a read-only spike measured so you can
decide before Task 4 (the poller) starts. Script: `node scripts/spike-edge-feasibility.mjs > /tmp/spike.json`
(read-only, no env, no auth, sends a User-Agent). All numbers below are from the run at 2026-12-01 17:58 UTC
(an earlier identical run at 17:53 UTC agreed within 0.1% on every count). Runs were from one home machine, not
from Vercel, so network times on Vercel may differ.

**Headline: a full scan does not fit in one minute.** The universe is about 8,300 events, 131,000 markets and
263,000 tokens, five to ten times larger than the plan assumed. See the verdict at the bottom.

## Q1. Gamma: how big is the universe, and how long does paging take?

Use `GET https://gamma-api.polymarket.com/events/keyset?closed=false&active=true&limit=100&after_cursor=<next_cursor>`.
The response is `{ events, next_cursor }`; stop when `next_cursor` is absent. `limit` is capped at 100 (200 and
500 silently return 100). Limits above 50 are served gzip-only, so the client must send `Accept-Encoding: gzip`
(Node `fetch` does this by default; plain `curl` without `--compressed` gets a 406). The old
`/events?offset=` endpoint still answers 200 but is flagged deprecated with a sunset date of 2026-05-01 that has
already passed, so do not build on it.

Walking every active, non-closed event took 168 pages and 66 s (62 s on the first run), strictly sequential
because each page needs the previous cursor. That is 16,747 events. Of those, 9,343 have two or more markets in
the payload and 8,319 have two or more legs that are open (active, not closed, `acceptingOrders` not false, with
`clobTokenIds`). Those 8,319 events hold 131,466 open markets and 262,932 tokens (every market has exactly two
tokens). The decoded JSON for the walk was 1.27 GB (about 7.6 MB per page), which matters for function memory.

The universe is dominated by sports. Events whose first open leg has fee type `sports_fees_v3` number 5,772 of
the 8,319 and hold 219,446 of the 262,932 tokens (83%).

## Q2. Which fields exist?

Counted (first run, 131,451 open markets in multi-leg events; the second run differs by under 0.02%): `description` 100%, `clobTokenIds` 100%,
`active` / `closed` / `enableOrderBook` 100%, `acceptingOrders` present on all but one and true on every one
present (7 active, non-closed markets overall have it false), `resolutionSource` present on 80% and non-empty on
62% (81,426). `negRisk` is on every market; 54,021 are true, and no negRisk event has a leg that is not negRisk.
At event level `negRisk` is true on 4,355 of 16,375 events where it is present, `enableNegRisk` is on all 16,720
(a second name for the same fact) and `negRiskAugmented` is true on 1,541. Fee fields are in Q4.

## Q3. Is there a batched order-book endpoint?

Yes: `POST https://clob.polymarket.com/books` with body `[{"token_id":"…"}, …]` returns one book per token.
Batch size probe: 1, 50, 100, 200, 300 and 500 all return 200 with the right count; 1,000 returns
`400 {"error":"Payload exceeds the limit"}`. I did not search between 500 and 1,000, so 500 is the largest
verified size, not necessarily the true maximum. Time per 500-token batch is about 170 ms (median) with a worst
case of 1.4 s.

Fetching every token (262,930 returned, 2 missing from the response) took 526 batches:
- sequential: 189 s (177 s on the first run);
- four requests in flight: 48.5 s (49 s on the first run).

The payload is about 222 MB per sweep. The documented limit for `/books` is 500 requests per 10 s
(https://docs.polymarket.com/api-reference/rate-limits); four in flight is about 24 requests per 10 s, far below
it. No 429s occurred in 1,320 requests, and no rate-limit headers are sent. I did not push concurrency higher, so
the ceiling is unknown. Facts the poller must handle: each book's `asks` array is sorted **descending** by price,
so the best ask is the **last** element; 96,540 of 262,930 books (37%) have no asks at all; and a requested token
can be absent from the response. Book fields: `market, asset_id, timestamp, hash, bids, asks, min_order_size,
tick_size, neg_risk, last_trade_price, version`.

## Q4. Where is the per-market taker fee?

On the gamma market object: `feesEnabled` (boolean), `feeType` (a category string) and `feeSchedule`
`{ rate, exponent, takerOnly, rebateRate }`. Of 131,466 open markets in multi-leg events, 130,613 have fees enabled
and 853 do not. Confirmed with one of each: "Kraken IPO by December 31, 2027?" has `feesEnabled: true`,
`feeType: finance_prices_fees`, `feeSchedule {rate 0.05, exponent 1, takerOnly true, rebateRate 0.25}`;
"Ukraine recognizes Russian sovereignty … by June 30, 2027?" has `feesEnabled: false` and no `feeSchedule`.
Observed schedules: rate 0.05 on 118,232 markets, rate 0.01 on 11,781, rate 0 on 600 (`zero_fees`); the exponent
is 1 and `takerOnly` is true on all of them. The legacy `takerBaseFee` / `makerBaseFee` fields are 1000 on every
fee-enabled market regardless of rate, and `GET /fee-rate?token_id=` returns the same legacy `base_fee`
(1000 vs 0), so neither is the real fee. Do not use them.

The formula (https://docs.polymarket.com/trading/fees) is `fee = C × feeRate × p × (1 − p)`, taker only, in
USDC. The docs describe `exponent` only as "exponent applied to the price component" and do not say how it
enters the formula. Since every observed exponent is 1, the per-share fee is `rate × p × (1 − p)`; if a market
ever shows another exponent the formula is **unknown** and the poller should return `null` (fee unknown) for it.

## Q5. negRisk semantics

From the official docs: negative risk is "a mechanism for multi-outcome events where only one outcome can win"
(https://docs.polymarket.com/concepts/negative-risk), and a negative-risk group has "exactly one market … resolves
Yes" (https://docs.polymarket.com/concepts/markets-events). So `negRisk` supports at-most-one, and in the
standard case exactly one. The same page describes **augmented** negative risk, where outcomes can be added after
the event starts, unnamed placeholders exist, and an unnamed winner resolves to "Other"; the docs say to trade
only named outcomes.

Live data matches: 4,339 of the 8,319 multi-leg events are negRisk, 1,534 of those are augmented, and 1,411 have
an explicit "Other" leg (`negRiskOther: true`). Placeholder legs are everywhere: 15,232 legs have titles like
"Person AC" and are still active and tradable by the open-leg filter. 265 negRisk events mix closed and open legs
(for example "Presidential Election Winner 2028": 128 legs, 58 open). Consequence for the classifier: for an
`exclusive` basket, "all open legs" is not the full outcome set when legs have closed or placeholders exist, so
buying YES on every open leg does not cover every way the event can resolve. Whether placeholder legs and mixed
closed/open events should be excluded is a rule decision for you; I have not made it.

## Q6. Same-rules guard yield

Script reimplementation of the Task 1 rule, on open legs. Structure found for 5,085 of 8,319 events; 3,234
have none of the three structures.
- Deadline boards: 397 candidates, 373 pass (94.0%). Failures: 16 differing `resolutionSource`, 8 description
  differences after masking.
- Threshold boards: 369 candidates, 308 pass (83.5%). Failures: 2 `resolutionSource`, 59 description
  differences after masking.
- Exclusive (negRisk) baskets: 4,319 candidates, 4,296 pass (99.5%); all 23 failures are `resolutionSource`.

Description failures come from real wording differences: in the samples the script printed, the Kraken and
Ostium deadline legs use two different sentences, and some threshold ladders say "any date between X and Y" on one
leg and "from market creation" on another. I did not review every failure by hand. Not measured: how
many of these candidates are real arbitrage once priced (that is the point of Tasks 2 to 3).

## Q7. Vercel

From the official docs: on Pro, cron can run once per minute (100 crons per project, per-minute precision;
Hobby is once per day) (https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing). With fluid compute, the
default function duration is 300 s on every plan and the maximum is 300 s on Hobby and 800 s on Pro and
Enterprise, with a 1,800 s extended maximum in beta (https://vercel.com/docs/functions/configuring-functions/duration).
Set it with `export const maxDuration = N` in the route file; the repo already does this (`/api/snapshot` 60,
`/api/backfill` 300). **Unknown:** which Vercel plan this project is on. I can't read that from here; if it is
Hobby, the every-minute cron is not possible at all.

## Verdict

Wall time for a full scan, measured: gamma walk 66 s plus a books sweep of 48.5 s with four requests in flight,
so about 115 s before any computation, against a one-minute cron. Sequential books would be about 255 s in
total. The plan's `maxDuration` could be raised (300 or 800 s on Pro), but a scan that takes about two minutes
overlaps the next cron tick, and moves about 1.3 GB of gamma JSON and 220 MB of book JSON through one function
per run.

fits in ~1 minute: no

Trade-off for you (I am not choosing):
1. **Scan less often** (for example every 3 to 5 minutes), keeping the full universe. Simple, but an edge that
   lives only a minute or two is missed.
2. **Narrow the universe.** Dropping sports cuts tokens from 262,932 to 43,486 (book sweep 8.8 s at four in
   flight) and still leaves 2,547 events (2,201 with a structure). But the 66 s gamma walk is unchanged because
   the filter is applied after fetching, so this alone still misses the minute unless gamma paging gets cheaper
   (a server-side filter or tag split is untested; I did not try one).
3. **Build the streaming worker now** (websocket books, gamma only for the event list), a separate process
   outside Vercel cron.
