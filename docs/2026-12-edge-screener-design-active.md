# Edge Screener — design (draft, 2026-12-01)

Status: **approved by owner 2026-12-01.** Nothing here is built yet.

## 1. Intent

Prediction Index becomes a tool that gives Polymarket traders a real, checkable edge. The owner wants
"a Bloomberg for prediction markets": people with access have the best data and analysis and trade
profitably on these markets.

- **First users:** retail and everyday Polymarket traders.
- **Long-term users:** quant and prop desks (Point72, Jane Street, Citadel). Every choice below has to
  hold up for a desk later, so that the retail product grows into the desk product.
- **What changes:** until now the product turned Polymarket prices into trustworthy signals for people
  pricing *other* assets (the SpaceX IPO record). Now the users trade the prediction markets themselves.
- **What stays:** the trust layer is still the moat. Every number is checked, witness-backed and
  hash-anchored, and the product never shows a fabricated number (D1–D26 still apply). Most Polymarket
  tools are noisy. A desk acts only on a signal it can verify.

## 2. The edges (owner's choice: 1 + 2)

### Edge 1 — Contradictions between related markets (structural)

These are boards inside one Polymarket **event** whose prices break logic that must hold:

| Family | Rule that must hold | Trade that profits when it breaks |
|---|---|---|
| Deadline-nested ("X by d₁ … dₙ") | P(by dᵢ) ≤ P(by dⱼ) for dᵢ < dⱼ | buy YES on the later leg + buy NO on the earlier leg |
| Threshold-nested ("above $X" ladders, "1450+/1470+") | P(> high) ≤ P(> low) | buy YES on the lower threshold + buy NO on the higher threshold |
| Exclusive categorical (at most one outcome wins) | Σ P(YES) ≤ 1 | Σ best NO asks < n−1 → buy every NO (phase 1 ships this side only) |

Each pair trade has a guaranteed minimum payout of 1 per share, whatever the outcome (for deadline
pairs: an event before d₁ pays 1, one between d₁ and d₂ pays 2, no event pays 1). So the edge is
**locked in at entry**, not statistical:

- `cost` = the sum of the **best asks** of the legs bought (executable prices, never midpoints)
- `gross_edge` = guaranteed payout − cost
- `net_edge` = gross_edge − fees (taken from the API per market; never assumed to be zero)
- `size` = shares available at those prices (the minimum depth across the legs bought, walking the
  book until the edge reaches zero)
- `annualized` = net_edge / cost, scaled by the days until the last leg resolves (capital is locked up
  until resolution)

**Witness rule (extends D5):** an edge exists only when every leg it uses has a real ask with real
depth. An empty book, a fabricated 0.5, or a side-less last trade means **no edge**. It is never
estimated.

**Same-rules guard (strict, my call):** a pair or basket counts only when all its legs belong to the
same event, have the same gamma `resolutionSource`, and have `description` text that is identical once
the leg's own date or threshold token is masked. Two markets with different resolution sources are not
nested, whatever their titles say. The spike measures how many candidate pairs this lets through;
loosening it later needs owner approval.

**Exclusive family (my call):** structure comes from Polymarket's `negRisk` event flag, never from the
price sum (the existing `assessExclusivity` sum band is a price test, with the same problem as the
nested case below). Only the **buy-every-NO** side ships in phase 1: it pays n−1 when at most one
outcome wins, and n when none does, so an incomplete outcome list can't turn it into a loss. The
**buy-every-YES** side needs proof that *some* outcome must win (a complete list, including an "Other"
leg), so it is deferred until that can be established from text. The spike confirms that `negRisk`
really means "at most one YES resolves".

**Gap found in the code:** `assessExclusivity` (`core/categorical.js:136`) classifies a board as
`nested_deadline` only when its prices are *already* monotone (`monotoneByKey`, eps 2.5pp). A
contradicting board, which is exactly what we want to find, falls through to `ambiguous` or
`non_exclusive`. The edge detector therefore needs a **text-only** structure classifier (deadline key
via `parseByDeadline`, threshold via the existing ladder parsers) that never looks at price. The
existing serve-path classification stays unchanged (D13 branch order).

### Edge 2 — Calibration (statistical)

This measures whether Polymarket's prices are historically right. "Sports markets priced 85–95% seven
days out resolved YES 97% of the time (n = 412)."

- **Source:** all resolved Polymarket markets (gamma `closed=true`) and their price history from
  CLOB `prices-history` at `fidelity=1440` (gotcha 14), sampled at fixed horizons before resolution
  (1d, 7d, 30d).
- **Bins:** category (gamma tags) × price band × horizon. Each bin shows n, the observed resolve rate
  and a Wilson 95% interval.
- **Honesty floor (D16):** a bin below the minimum n shows `collecting`, never a rate. On an open
  market, the calibration signal is the gap between the current price and its bin's historical resolve
  rate, shown **only** when the interval excludes the current price, and always labelled *statistical,
  not guaranteed*.
- **Which price is compared (my call):** bins are built from the historical price series (midpoint or
  last trade, labelled as such). On an open market, the gap is measured against the **best ask** of the
  side you would buy, so the displayed edge is one you could actually pay for.
- **Scope:** all resolved markets the API returns, with a minimum-volume floor (set by the builder) so
  that dead markets don't distort bins.
- Our own 38 resolved prod markets are too few to stand alone. They become a cross-check.

## 3. What the user sees

**Screener (its own page, phase 1; owner's choice).** It lives on its own route next to the watchlist.
The current home page (watchlist rail + detail view) stays as it is, so invited users keep what they
know and the existing 2c gates stay valid. A live table of current edges, ranked by net edge after costs.
Columns: market/event, family, legs and side to buy, cost, net edge, annualized, size available,
days to resolution, age of the quote, confidence. Filters: family, minimum edge, minimum size,
category, resolves within N days. Edges that are real but not tradable (net ≤ 0 after costs) can be
toggled on, and are marked as such, never mixed in as tradable.

```
EDGE SCREENER                                    updated 00:42 ago · 1,184 markets scanned
FAMILY     EVENT                         TRADE                          NET    ANN.   SIZE   RESOLVES
deadline   Fed cuts by …                 YES Jun + NO Mar               +3.1¢  41%   $820   112d
threshold  BTC above … on Dec 31          YES $110k + NO $115k          +1.4¢  88%   $2.1k   30d
exclusive  Next UK PM                    NO ×7                          +0.9¢  12%   $340  210d
```

**Market page (phase 1 basic, phase 2 full).** Each row links to the market: its legs and live
books, the contradiction with the exact trade and its maths, calibration for its bin (phase 2), and
its history. It builds on the existing detail view (`components/zones/`).

**Signal record (phase 3).** Every edge the screener publishes is recorded when it appears and when
it disappears, and is scored once the market resolves (realised P&L at the quoted prices and size).
This public track record is what a desk will ask for first.

## 4. Approach (owner's choice: A, built the C way)

Keep the stack (Next.js on Vercel, Supabase). Ingestion polls every minute. All market data comes in
through **one interface**, so a streaming worker (approach B) can replace the poller later without
touching `core/` or the screener.

```
  ┌──────────────── lib/ingest/ (interface) ────────────────┐
  │ listUniverse()  → active events + legs (gamma, paged)    │
  │ getBooks(tokens)→ witness-bearing quotes (CLOB, batched) │
  │ impl: poller (now) │ websocket worker (later, approach B)│
  └─────────────────────────────┬───────────────────────────┘
                                ▼
  core/edges/ (pure): structure classifier → pair/basket builder → edge maths → validate
                                ▼
  lib/edges-store: write current edges (replace) + edge open/close events (append)
                                ▼
  app/(app)/screener  →  market page  →  (phase 3) signal record
```

- **Cron:** a new `/api/scan` route on `* * * * *`, bearer-authed and excluded from session middleware
  (gotcha 10). The existing `/api/snapshot` twice-daily watchlist cron stays as it is.
- **Universe (my call):** contradictions only exist inside multi-market events, so the scan covers
  multi-market events only. Single-market events are left out by design, not as a fallback.
- **Storage:** store the **current** edge set (replaced on each scan) plus an **append-only edge event
  log**. Events: `opened`, `closed`, and `resized` only when available size moves by ≥ 25% or the net
  edge moves by ≥ 0.5¢ (thresholds tunable), so one-minute noise doesn't grow the log. No per-minute
  snapshot of every market.
- **Trust and reproducibility (my call):** every `opened` and `closed` event stores the **raw book
  levels it walked** for every leg, plus their sha256. Any published edge can be recomputed from its
  own stored books. Edge records pass a JSON-schema validator before any write (D10 pattern).
- **Scoring rule (fixed now, used in phase 3):** an edge is scored at the price and size of its
  **first `opened` event**, never the best price seen later, so the track record can't be
  cherry-picked.
- **Calibration:** a separate operator-run backfill script, then a daily refresh of newly resolved
  markets. Its output is a `calibration_bins` table.
- **Access:** behind the existing login and invite system for now (my call). Public and paid access
  are decided later.

## 5. Phases

1. **Universe scan + contradiction screener.** Ingest interface + poller, text-only structure
   classifier, edge maths with costs and depth, current-edges table and event log, screener page,
   basic market page. *Done when:* a minute-by-minute scan of the active universe runs on prod,
   every edge shown is reproducible from its stored book hash, and tests cover each family including
   the witness and same-rules guards.
2. **Calibration.** Backfill, bins, calibration on the market page and as a screener column/filter.
3. **Signal record.** Scoring at resolution, a track-record page, then (later) an API for desks.

## 6. Goals, non-goals, anti-goals

- **Goals:** find tradable edges across all of Polymarket within about a minute; every number
  checkable; a track record that proves the edges were real.
- **Non-goals (for now):** placing trades or connecting wallets; wallet/flow analytics; sub-minute
  latency; venues other than Polymarket; a public API; alerts (they come once we know which edges hold
  up).
- **Anti-goals (a failure even if it runs):** an edge computed from midpoints or from a fabricated
  CLOB price; an edge shown as tradable that disappears after fees or spread; calling a statistical
  edge guaranteed; pairing legs whose resolution rules differ.

## 7. Constraints and risks

- Every D1–D26 decision and hard rule in `CONTEXT.md` still applies. The parity test and the frozen
  SpaceX record are untouched.
- **To verify with a spike before planning phase 1** (I believe these hold but have not checked them):
  Vercel Pro allows a per-minute cron; a full-universe scan fits within one function's time limit;
  CLOB offers batched order-book requests; Polymarket's rate limits allow the request volume; where
  the API exposes fees per market; what `negRisk` guarantees. **If the scan still can't fit in about a
  minute** across multi-market events, stop and bring the trade-off back to the owner (scan less often,
  or build the streaming worker now). Don't pick one silently.
- **Resolution risk:** UMA disputes or ambiguous wording can break a "guaranteed" pair. The market page
  must say so, and the same-rules guard exists to limit it.
- **Not legal advice:** publishing trade signals to retail traders may carry regulatory duties, and
  Polymarket access is geo-restricted. Get this reviewed before any public or paid launch.

## 8. Left to the builder

Table and column names; the minimum-n for calibration bins; how many book levels to walk; the
screener's visual detail within the LEDGER design language (D23); test fixture design (hermetic,
D19/CI).
