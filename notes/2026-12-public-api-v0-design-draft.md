# Public API v0: keyed, read-only — design (2026-12-19)

Status: **draft, decision-ready, nothing built.** Plan PR 6.5 (b). The plan keeps the keyed API at design-only this
round; CSV export for signed-in users (PR 6.3) is the interim answer to the product audit's "desk API + bulk export"
item, which stays partly open. Building this needs the owner's terms review (O5) first.

## 1. Why, and for whom

- **Who:** a small number of desks and power users who want to pull what the site shows into their own tools and
  check our published signals against their own fills. The signal-record design already promised "later, an API for
  desks".
- **What they get that a scraper can't:** every row carries the hash that re-checks it (`booksSha256` for edges,
  `resolutionSha256` for scores, `raw_sha256` for market records) and the methodology and bins versions it was
  computed under. The API sells *proof*, not prices.
- **Non-goals:** writes of any kind, placing or routing orders (stays out by ruling), raw order books or ticks (see
  §8), anything that triggers a compute or a write on our side.

## 2. Endpoints (v0)

All under `/api/v0/`, `GET` only, JSON, key required on every route.

| Route | Returns | Source (existing read model) |
|---|---|---|
| `GET /opportunities` | Current edges and calibration signals as the home page lists them: kind, legs with Polymarket links, executable asks, size, net after both fee models, annualized, `tradable` + reason, `asOf` per price, `booksSha256` | `lib/opportunities-*.mjs` |
| `GET /edges/:id` | One edge: current state if open, its append-only event history (opened/resized/closed), anchor, the books it touched | `lib/edge-read.mjs` |
| `GET /calibration/:marketId` | The calibration view for one market: bin, band, horizon, Wilson bounds, n, `binsVersion`, live/unconfirmed status, current signal if any | `lib/calibration-read.mjs` |
| `GET /track-record` | Scored (settled) signals only, guaranteed and statistical kept separate, with the aggregates and CIs the page shows; never a summed dollar total | `lib/record-*.mjs` |
| `GET /market/:slug` | The latest **stored** record for a market (shape, derived values, confidence, `raw_sha256`) | record cache read only |

Rules carried over from the product:

- `/market/:slug` **never computes.** Today `/api/market` computes on demand and writes rows; the API reads only what
  is already stored and returns `404 not_tracked` otherwise. A keyed caller must not be able to make us fetch,
  compute or write (this is the reason `/api/market` was gated).
- `/track-record` serves settled rows only, matching the public track-record variant (PR 6.1, behind its flag).
- Stale is never tradable, statistical is never labelled guaranteed, and nothing is summed across shared legs: the
  API returns the same predicates the UI uses, from the same functions (D3, D31, D43).
- Filters on `/opportunities`: `kind=guaranteed|statistical`, `tradable=true`, `minNet`, `hurdle` (as the UI's
  `?hurdle=`), `updatedSince`.

## 3. Response envelope

```json
{
  "data": [],
  "meta": {
    "apiVersion": "v0",
    "asOf": "2026-12-19T21:04:00Z",
    "methodologyVersion": "1.21.0",
    "schemaVersion": "…",
    "binsVersion": "…",
    "sha256": "<sha256 of canonical JSON of data>",
    "sources": { "scanAt": "…", "universeVersion": "…" }
  },
  "page": { "next": "<opaque cursor or null>", "limit": 50 }
}
```

- `asOf` is when the underlying rows were written (scan time), not when the request was served. Each price inside
  `data` keeps its own as-of (D44).
- `sha256` covers the canonical JSON (`canonicalJson`, the same function `core/` hashes with) of `data`, so a client
  can detect silent changes; row-level hashes stay inside each row.
- Errors: `{ "error": { "code": "rate_limited", "message": "…" }, "ref": "…" }`. 5xx keep the existing
  `{error:'internal', ref}` shape (`lib/safe-error.mjs`), never raw error text.

## 4. Authentication and keys

- **Issue:** keys are created by the owner (or by a signed-in user only once the owner allows it), shown once,
  labelled, scoped to v0 read, tied to a user account. No self-serve sign-up in v0.
- **Format:** a public key id plus a long random secret, sent as `Authorization: Bearer <key>`. Never in a query
  string (it ends up in logs and referrers).
- **Storage:** only a hash of the secret is stored, looked up by the key id and compared in constant time. The secret
  is high-entropy random, so a fast hash is enough; the plaintext is never logged or stored.
- **Table sketch:** `api_keys (id, user_id, label, key_id, secret_hash, scopes, tier, created_at, last_used_at,
  revoked_at)` and `api_usage_daily (key_id, day, requests, rows)`; RLS deny-all, service role only, explicit grants
  in the migration (Gotcha 1–2), ledger insert at the end.
- **Revocation** takes effect within the key cache's lifetime (≤ 60 s).

## 5. Rate limits, caching, cost

- **Per-key limits:** a burst limit per instance in memory (e.g. 60 requests/min) and a daily quota counted in
  Postgres (one increment per request, batched per instance where possible). Tiers: `trial` 1k/day, `desk` 20k/day,
  numbers to tune after first use. 429 with `Retry-After`.
  Alternative: a hosted rate-limit store (a Redis-type service via the Vercel marketplace): more accurate across
  instances, but a new vendor and env var (O7). v0 does not need that precision.
- **Caching:** responses are per key, so no shared CDN cache (`Cache-Control: private, max-age=30`). Behind the auth
  check, each resource is read through a short server-side data cache (≈ 60 s, the scan cadence), so the database
  sees about one read per resource per minute however many callers there are. This matters: Supabase egress is
  already over target.
- **Size caps:** `limit` ≤ 200 (default 50); event histories paged; no unbounded list (PostgREST's 1,000-row cap,
  Gotcha 13, must never truncate silently).
- **Cost:** two small tables and one migration; route handlers reuse existing read models. Marginal Supabase egress
  is bounded by the data cache, not by caller count. No new vendor in the recommended form.

## 6. Pagination

Keyset, never offset: the cursor encodes the stable sort key plus id (for example `(firstSeenAt, id)` for
opportunities, `(scoredAt, id)` for the record), opaque base64 to callers. A cursor is valid against the same
filters only; a changed filter returns `400 cursor_mismatch`. Live lists change every minute, so the doc must say a
walk across pages is not a snapshot; `meta.asOf` per page lets a client detect that.

## 7. Versioning and deprecation

- The URL carries the API version (`/api/v0/`). The methodology, schema and bins versions move independently (D22)
  and are reported in `meta`, not in the URL.
- **v0 is explicitly unstable:** additive changes any time; breaking changes with 30 days' notice by email to key
  holders and a changelog in the docs.
- **v1 (later) is stable:** breaking changes only in a new major; the old major runs at least 6 months after the new
  one ships, with `Deprecation` and `Sunset` response headers during that window.
- A methodology bump that changes numbers (not shape) is not a breaking API change, but it is announced, and every
  row says which methodology made it.

## 8. Abuse controls

- Keys only, issued by hand in v0; per-key quotas; instant revoke; per-key usage logged daily.
- No CORS: the API is server-to-server. A key used from a browser would leak.
- Nothing a caller sends can trigger an upstream fetch, a compute or a write (§2).
- Response caps (§5); request bodies ignored (GET only).
- Watch for resale: a key whose volume looks like redistribution (many distinct downstream patterns, round-the-clock
  full pulls) is reviewed; the terms (§9) must make resale a breach.

## 9. Legal and terms questions for the owner (O5)

Read 2026-12-19, paraphrased: Polymarket's terms (effective 2026-08-11) bar capital-markets firms and data
distributors from accessing site data, raw or derived, without written consent, bar redistributing or commercially
exploiting that data for them, and restrict automated collection. The product audit also flags an exclusive
institutional data distributor for Polymarket. The API's intended first users are desks, so this is the central
question, not a footnote.

1. Can we offer an API at all, to anyone, built on data we collect from Polymarket's public endpoints? Does it
   matter that we serve derived analytics (proofs, signals, scores, hashes) rather than prices?
2. Are desks (capital-markets clients in the terms' sense) excluded entirely, unless Polymarket consents? Should we
   ask Polymarket for written consent or a partnership before building?
3. Our own API terms: no resale, no redistribution, attribution, "not investment advice", "guaranteed means
   guaranteed only if every leg resolves as worded", no warranty on uptime or accuracy, our right to revoke.
4. Geography: Polymarket trading is unavailable in the US and other places; is serving signals to users there an
   issue for us?
5. Live vs delayed: live opportunities stay behind login on the site (ruling on public pages). Should the API serve
   them live, or delayed for some tiers?

## 10. Recommendation and owner decisions

- **Recommendation:** do not build until counsel answers §9 questions 1–2. If cleared, build v0 exactly as above:
  five read-only routes over existing read models, owner-issued keys, Postgres quotas, a 60 s data cache, no new
  vendor. Effort ≈ M (one migration, a key admin script, routes, docs page, gate for key auth and rate limits).
- **Owner decides:** (1) go / no-go after counsel; (2) who may get keys in v0 (named desks only is the default);
  (3) live or delayed opportunities; (4) whether a hosted rate-limit store is wanted (O7).
- **Open (engineering):** whether the data cache survives across Vercel instances well enough to keep DB reads at
  one per minute (measure after launch); the exact quota numbers.
