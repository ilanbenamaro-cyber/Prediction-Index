# Architecture: current code map

What lives where, as of 2026-12. Design rationale lives in the feature notes in `notes/` and the decision rows in
`CONTEXT.md`. The June 2026 design this replaced is `notes/archive/2026-06-architecture-design.md`; code comments
that cite "ARCHITECTURE §N" refer to that archived document.

## Layers

```
Polymarket (gamma, CLOB, data-api)
   │  lib/ingest/http.mjs  (the one HTTP client)
   ▼
core/   pure: formulas, classifiers, record builders, validation, hashing. No network, no DB, no clock.
   ▼
lib/    I/O: ingest, Supabase stores, cron runners, cache, read models, formatting for pages
   ▼
app/ + components/   Next.js routes, crons and UI
```

Rule: formulas live once, in `core/` (D3). `lib/` orchestrates and stores; the UI only formats stored values.

## core/ (pure)

- **Shape registry** `core/shapes/index.js`: one ordered list, order = routing precedence (`deadline_cdf`, `binary`,
  `directional_touch`, `bucket_pmf`, `survival`, `unsupported`, `categorical`). One file per shape in `core/shapes/`.
  Compute, the lifecycle probe, backfill, history, the rail scan and search route through it.
- **Fetch** `core/fetch.js`: provenance-aware fetcher and router. It never opens a socket: the transport is injected
  (`lib/ingest/core-transport.mjs` installs the default).
- **Record builders:** `snapshot.js` (ladder/survival), `binary.js`, `touch-record.js` + `touch.js`, `bucket.js` +
  `bucket-guard.js`, `categorical.js` (D13 exclusivity guard), `deadline-cdf.js`; shared math in `stats.js` (PAVA),
  `metrics.js`, `analytics.js`, `confidence.js`, `freshness.js`, `lifecycle.js`, `settlement.js`, `tail-mass.js`,
  `money.js`, `format.js`; Tier 2 only in `scenarios.js`; prose in `narrative.js`.
- **Validation:** `validate.js` + `schema/record.schema.json` (firewall, invariants, hash). Versions in
  `methodology.json`, `assumptions.json`. Market configs in `markets/` (static manifest, no file reads at runtime).
- **Edges** `core/edges/`: `structure.js` (text-only classifier), `book.js` (ask-side basket walk with fee top-up),
  `fee-models.js` (worst of the USDC and share fee models), `detect.js`, `validate.js` + `edge.schema.json`.
- **Calibration** `core/calibration/`: `sample.js` → `bins.js` (versioned bins, out-of-sample live gate) →
  `candidates.js` → `signal.js`; `stats.js` (Wilson, bands, horizons), `category.js`, `config.json` (owner knobs,
  hashed into the bins version), `validate.js`.
- **Timing** `core/timing/`: `legs.js` (leg deadlines, ET), `proof.js` (proven nesting), `curve.js` (timing curve),
  `day.js`.
- **Record** `core/record/`: `score.js` (finality and scoring), `value.js` (what counts).
- **History** `core/history/`: `derive.js`, `series.js` (pure derivations over history rows).
- **Text** `core/text/templates.js`: question masks shared by the classifier and the router.

## lib/ (I/O)

- **Ingest** `lib/ingest/`: `http.mjs` (the one client), `poller.mjs` (universe walk, books), `price-history-v2.mjs`
  (data-api history), `fees.mjs`, `core-transport.mjs`.
- **DB** `lib/db/service.mjs` (the one service-role client) + `postgrest.mjs` (missing-schema predicates, pagers).
  `lib/read-only-client.mjs` makes operator clients read-only by construction. Browser/server session clients:
  `lib/supabase/{client,server}.ts`; signed-in user per request: `lib/auth/session.ts`.
- **Stores:** `cache.mjs` (the only record-cache writer), `history-store.mjs`, `edges-store.mjs`,
  `signal-log-store.mjs` (edge and calibration event logs), `calibration-store.mjs`, `record-store.mjs`,
  `record-display-store.mjs`, `cron-store.mjs`, `watchlist.mjs`.
- **Runners** (I/O injected, testable): `serve-market.mjs` + `compute.mjs` (on-demand record), `universe-run.mjs`,
  `scan-run.mjs`, `calibration-refresh-run.mjs`, `score-run.mjs`, `backfill.mjs`.
- **Cron plumbing:** `cron-run.mjs` (`withCronJob`: lease + heartbeat, 0026), `cron-auth.mjs` (bearer),
  `cron-route-status.mjs` (middleware exemptions, exact match), `health.mjs` (pure half of `/api/health`).
- **Flags** `flags.mjs` (committed defaults, env overrides, loud on bad values; `alertChannels()`: email / Telegram
  dormant until their keys exist).
- **Alerts** `lib/alerts/` (plan 6.2, migration 0033): `rules.mjs` (pure: rule kinds, params, THE predicate
  tradable + fresh + present, matching, dedupe keys), `run.mjs` (end of `/api/scan`, `/api/score`, `/api/snapshot`;
  never throws, missing tables = off), `store.mjs` (service role, crons only), `inbox.mjs` (session client, RLS: the
  page and the bell), `deliver.mjs` (Resend / Telegram adapters, re-check the book at send time), `wire.mjs`; words in
  `lib/alerts-format.mjs`.
- **Read models and formatting:** `opportunities-*.mjs`, `edge-read.mjs`, `calibration-read.mjs`, `record-*.mjs`,
  `detail-data.mjs`; display formatting in `fmt.mjs` (the one formatter) and the `*-format.mjs` modules.
- **Gate checks** (pure halves of the gates): `verify-edges-checks.mjs`, `verify-calibration-checks.mjs`,
  `verify-scores-checks.mjs`, `verify-grants-checks.mjs`, `migration-ledger.mjs`, `plausibility.mjs`.
- `safe-error.mjs`: 5xx bodies are `{error:'internal', ref}`, never raw error text.

## app/ (routes and crons)

- **Pages** `app/(app)/` (signed in, `components/shell/AppFrame.tsx`): `/` Opportunities, `/markets`, `/watchlist`,
  `/edge/[id]`, `/calibration/[marketId]`, `/alerts` (inbox + rule editor; the bell in the top bar); `/screener*`
  redirect. Auth pages `app/(auth)/{login,signup,reset-password}`; `/reset-password` (+ `/update`) is the account
  recovery path (SEC S-12, Supabase PKCE recovery, rules in `lib/password-reset.mjs`; public, exact paths).
- **Public surface** (PR 6.1, ruling R1; exact paths in `lib/public-paths.mjs`): `app/(public)/` `/welcome` (static
  snapshot `lib/welcome-snapshot.json` from `scripts/dry/welcome-snapshot.mjs`), `/how-it-works`, `/terms`, plus
  `app/robots.ts`, `app/sitemap.ts`, `app/opengraph-image.tsx`; static, never Supabase, public shell
  `components/public/PublicShell.tsx`. `app/(record)/track-record`: app frame for members; public view (settled rows
  and aggregates) for signed-out visitors only while `flags.publicTrackRecord` is on (default off, O5). Disclaimer
  footer `components/public/SiteFooter.tsx` on every layout (words in `lib/legal-copy.mjs`).
- **UI gallery** `app/(gallery)/dev/gallery/` (local only, `UI_GALLERY=on`; 404 and gated otherwise, `lib/ui-gallery.mjs`):
  every page view and component on fixtures from `test/fixtures/gallery/`. Design tokens and rules:
  `notes/2026-12-design-system-active.md`.
- **API** `app/api/`: `market` (session or cron bearer), `search`, `health` (public, ages only).
- **Crons** (`vercel.json`, CRON_SECRET bearer): `snapshot` 02:00 + 18:00 UTC, `universe` every 15 min, `scan` every
  minute, `calibration-refresh` 03:30 UTC, `score` hourly; `backfill` is a bearer route kicked per market.
- `middleware.ts`: session refresh + auth gate (Node runtime; the gallery skips it only with the flag on; static public
  paths skip the session; signed-out `/` → `/welcome`); `next.config.mjs`: security headers.

## components/

- `opportunities/` (home view and list, live quote), `zones/` (market detail views per shape, watchlist, charts),
  `screener/` (edge and calibration detail), `record/` (track record), `shell/` (nav), `ui/` (`ErrorState`).

## scripts/

- `gates/`: live verify gates, `npm run gate:<name>`; exit 0 pass / 1 fail / 2 not run + recipe.
- `ops/`: operator tools, dry by default, `--apply` to write, `--prod` reads `.env.prod`.
- `dry/`: read-only dry runs and measurements.
- `dev/`: dev seeds, the `predev` one-server guard, test hooks.
- `operator-env.mjs`: shared target/client factory; prints the target project and refuses mismatches.

## supabase/

- `migrations/NNNN_name.sql` + `NNNN_name_down.sql`, applied by hand in order (dev, then prod).
- Ledger: `schema_migrations` (0031); every later migration ends with its ledger insert.
  `npm run gate:migrations` compares files, ledger and live schema.

## CI

- `.github/workflows/ci.yml` (`hermetic-tests`, required on `main`): audit, `node --test`, `tsc --noEmit`,
  `tsc -p tsconfig.check.json`, eslint on changed files + prettier on added files, `next build`; no secrets.
- `.github/workflows/health.yml`: polls `/api/health`, one issue per red job.
- `.github/dependabot.yml`: npm weekly, actions monthly.

## Design notes for features not built yet

- Book archive (per-minute top-5 levels to object storage, Parquet, volume and cost): `notes/2026-12-book-archive-design-draft.md`.
- Public API v0 (keyed, read-only endpoints, envelope, limits, terms questions): `notes/2026-12-public-api-v0-design-draft.md`.
- Cross-venue equivalence registry (rule-diff first, Kalshi access, why deferred): `notes/2026-12-cross-venue-registry-design-draft.md`.

## test/

- `node --test`, hermetic (no env, no network). `test/fixtures/` holds frozen oracles, including the SpaceX parity
  record and byte copies of the v1 archive.
