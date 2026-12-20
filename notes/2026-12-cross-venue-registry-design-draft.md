# Cross-venue equivalence registry (Kalshi and others) — design (2026-12-19)

Status: **draft, decision-ready, deferred by decision; nothing built.** Plan PR 6.5 (c). The product audit's
cross-venue item and the data audit's Kalshi items stay open on purpose. This note says how it would be built so the
decision to start is cheap later, and why not now.

## 1. The idea in one line

A registry that says, for a pair of markets on two venues, **"same rules: proven"** or **"different: <clause>"**,
decided from the resolution text alone and reject-first, the way D29/D33/D36 decide nesting today. Edges between
venues come second, and only on proven pairs.

## 2. Why rule-diff first

- Cross-venue tools on the market match by title similarity and tell users to check the rules themselves; research
  cited in the product audit names the lack of a machine-checkable notion of "same event" as the core gap, and
  wording mismatch as the main way cross-venue arbs fail. A wrong pair is not a small error: it is a "guaranteed"
  trade that can lose on both legs.
- We already own the hard part: text-only proofs that reject anything not on an allow-list (`deadlinePairVerified`
  in `core/edges/detect.js`, D33's one-sentence window rule, D36's "by" form and its rejects, D37's proven nesting).
  The registry applies the same discipline across venues.
- The registry is useful **without any arb**: a side-by-side rule diff ("Polymarket resolves on the AP call;
  Kalshi on certification") is information a trader can use, and proven symbology is something desks ask for.

## 3. Reject-first equivalence rule (proposal)

Two markets A (venue 1) and B (venue 2) are `proven` equivalent only if every clause below is extracted from both
texts by an allow-listed pattern and the extracted values are equal. Any clause that fails to parse on either side,
or parses to different values, makes the pair `different` (with that clause named) or `unverified` (parse failure).
Nothing is ever inferred from titles, tickers or categories.

| Clause | Equal means | Typical reject |
|---|---|---|
| Event | Same subject and same outcome condition after normalization (names, units) | "wins the election" vs "is certified the winner" |
| Threshold | Same number, unit and comparator (`above` vs `at or above` is different) | `>` vs `≥`; close vs intraday high |
| Window | Same start and end instant, timezone resolved (11:59 PM ET style rules as in D37) | ET vs UTC cut-offs; "by" vs "on" |
| Resolution source | Same named source and the same revision policy | "AP" vs "official results"; first print vs revised data |
| No / void handling | Same default outcome and same void or early-close conditions | One venue voids on postponement, the other resolves No |
| Settlement timing | Payout depends only on the event, not on when a venue settles | Long settlement timers or provisional results on one side |

Expect `proven` to be rare. The rule is designed to say "different" whenever there is doubt; a low hit rate is the
cost of the word "proven".

Cross-venue edges (later) reuse D28 unchanged per leg: real executable asks with depth on both venues, each venue's
own fee model at its worst case, stale books never tradable, plus a settlement-currency and capital-lockup line. A
pair whose rules hash has changed since its proof is not tradable until re-proven.

## 4. Data model

- `venue_markets (venue, venue_market_id, title, rules_text, rules_sha256, resolution_source, open_time, close_time,
  expected_resolution_time, status, fetched_at)`: one row per market per venue, text stored verbatim, hash of the
  normalized text.
- `equivalence_pairs (pair_id, a_venue, a_id, b_venue, b_id, status proven|different|unverified, clauses jsonb,
  proof_version, a_rules_sha256, b_rules_sha256, decided_at)`: `clauses` holds each clause's extracted values on both
  sides and which one failed. Append a new row on any change (insert-once history, like edge anchors), never update
  in place, so a proof is re-checkable against the exact texts it saw.
- **Candidate generation** (which pairs to test) may use fuzzy matching on titles and dates, because a candidate is
  only a question; the answer always comes from §3. Candidates that fail are kept as `different` with the reason, so
  the UI can show "we checked, and here is why not".
- A pure classifier in `core/venues/` (no network), fixtures with live wording from both venues per family (Gotcha
  12), a read-only `verify-equivalence` gate that re-derives every `proven` pair from stored text.

## 5. Kalshi access (checked 2026-12-19)

- **REST market data is public:** a read-only `GET` of open markets and of a market's order book on Kalshi's public
  API returned 200 with no credentials today. Each market carries `rules_primary` and `rules_secondary` text, close
  and expiration times and settlement fields, which is what §3 needs.
- **Streaming needs signed auth:** Kalshi's docs say the WebSocket handshake requires API-key headers even for public
  channels, and authenticated requests are signed per request (Ed25519 or RSA-PSS keys, timestamped). That means a
  Kalshi account, a key pair held as a server secret, and signing code (O7, and possibly a KYC'd account).
- **Polling vs streaming:** v1 of the registry needs only rules text and occasional quotes, so public REST polling is
  enough. Cross-venue edges at executable asks every minute could start on REST polling too; streaming (signed) is
  needed only for latency, which the plan already rules out for now (websocket ingest is "not now").
- Kalshi's own terms on data use were **not reviewed** for this note (unverified); they belong in the same counsel
  pass as Polymarket's (O5).

## 6. User overlap

- Polymarket's international venue is not available to US persons (its terms say so, and our footer says so). Kalshi
  is a US-regulated exchange whose users are mainly in the US. So the set of users who can legally trade **both legs**
  of a cross-venue arb is small; for most of our users the arb half of this feature is unusable.
- Polymarket's separate US venue changes this picture for some pairs (the product audit lists polymarket.com vs
  Polymarket US as a second pair to prove), but its market set, fees and data access were not checked here
  (unverified).
- The registry half is useful regardless of where a user can trade: it explains differences and gives desks proven
  symbology.

## 7. Why it stays deferred

1. **Effort L:** a second venue's ingest, a new classifier family with its own fixtures and gate, two new tables, UI
   for the diff, and fee and settlement models for a second venue.
2. **Few users can act on cross-venue edges** (§6), so the money side does not justify L now.
3. **Signed auth and accounts** for anything beyond REST polling (O7), and a terms review for a second venue (O5).
4. **Rarity of proven pairs is unknown.** Building edges before knowing how many pairs survive §3 risks an empty
   feature.
5. Phase 6 priorities ahead of it (public surface, alerts, CSV export, resolution-risk flags) serve every user.

## 8. Recommendation and owner decisions

- **Recommendation:** keep deferred. When it is picked up, start with a **read-only survey**, not a build: pull
  Kalshi's public markets, generate candidates against our universe for two or three families (crypto price
  thresholds, Fed decisions, elections), run a draft §3 rule by hand, and report how many pairs are `proven`,
  `different` (by clause) and `unverified`. Build the registry only if the survey finds enough proven pairs to matter;
  build cross-venue edges only after the registry ships and holds. Survey effort ≈ S–M, no account needed.
- **Owner decides:** (1) when to run the survey; (2) whether Polymarket US is in scope as the second venue instead of,
  or before, Kalshi; (3) the terms review for Kalshi data (O5); (4) a Kalshi account and key only if edges are ever
  approved (O7).
- **Open:** whether settlement-timing differences (provisional results, settlement timers) can ever be equal enough
  to call a pair proven for a guaranteed edge, or only for the informational diff.
