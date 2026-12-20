# Prediction Index

A trader-edge screener for Polymarket, built on a verified-data core.

- **Guaranteed edges:** structural contradictions between related markets (nested deadlines, threshold ladders,
  exclusive boards), priced at executable asks with fees, depth and staleness checked before anything is called
  tradable.
- **Calibration signals:** statistical, not guaranteed. A signal appears only where history shows a price band has
  been systematically mis-priced, the bias held out of sample, and the Wilson bound still beats ask + fee.
- **Signal record:** every logged edge and signal is scored once all its legs settle, write-once, at the first
  logged moment it counted (never a later, better price). Page: `/track-record`.
- **Market pages:** per-market records for seven routed shapes (proven deadline ladder, binary, directional touch,
  bucket PMF, survival curve, categorical, and an explicit "unsupported" verdict), with history and watchlists.

## Trust model

- **Hashed inputs.** Every served record carries its raw Polymarket inputs and a sha256 over them, re-checkable in
  the browser. The frozen SpaceX record (v1) is the provenance anchor and is guarded by a parity test.
- **Firewall.** Market-derived numbers live under `derived`; anything resting on an assumption lives only under
  `derived.scenarios` with sourced assumptions. Validation fails the build otherwise.
- **Fail loud.** No fabricated number: missing witnesses (an empty book, a side-less trade) produce `null` or a
  typed refusal, never a substitute. Gates exit 0 pass / 1 fail / 2 not run.
- **Write-once record.** Edge and calibration event logs and the score table are append-only or insert-once;
  corrections are new rows that supersede old ones.

Methodology: [`METHODOLOGY.md`](METHODOLOGY.md).

## Stack

- **App:** Next.js 15 (App Router) + TypeScript, ESM, on Vercel. Crons are declared in `vercel.json`.
- **DB and auth:** Supabase (Postgres + RLS + auth). Migrations in `supabase/migrations/`.
- **Data:** Polymarket gamma (metadata), CLOB (books, prices) and data-api (price history). No other source.
- **Code map:** [`notes/ARCHITECTURE.md`](notes/ARCHITECTURE.md).

## Run locally

Requires Node 22 (`.nvmrc`).

```bash
npm ci
cp .env.example .env.local   # then fill in your own dev project's values; never commit secrets
npm run dev                  # one dev server only: the predev guard refuses a second (DEV_GUARD=off bypasses)
```

Environment variables are documented in `.env.example` (Supabase URL and keys, `NEXT_PUBLIC_*` browser values,
`PUBLIC_APP_URL`, `CRON_SECRET` for the cron routes, the `CALIBRATION_SCAN` flag). The service-role key is server-only
and must never be prefixed `NEXT_PUBLIC_`. Operator scripts read `.env.local` (dev) and, with `--prod`, a separate
gitignored `.env.prod`; `scripts/operator-env.mjs` prints the target project and refuses mismatches.

Production-like local run (there is no `start` script):

```bash
rm -rf .next && npx next build && npx next start -p <port>
```

## Tests and gates

```bash
npm test                          # node --test: the hermetic suite (no env, no network), includes SpaceX parity
npx tsc --noEmit                  # TypeScript
npx tsc -p tsconfig.check.json    # checkJs over core/ lib/ scripts/ app/ components/
npx eslint <changed files>        # CI lints changed files; prettier --check on added files
```

Live gates run against a Supabase project (dev by default, `--prod` where supported) and are operator-run:

```bash
set -a; . ./.env.local; set +a; export SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY
npm run gate:phase2b-isolation    # RLS isolation proof
npm run gate:invite-flows
npm run gate:edges -- --prod      # args after --; the full list is the gate:* scripts in package.json
```

CI (`.github/workflows/ci.yml`, required on `main`) runs `npm audit --omit=dev --audit-level=high`, the suite, both
typechecks, lint on changed files and `next build` with dummy public env and no secrets. `health.yml` polls
`/api/health` and opens an issue per red job.

## Deploy

- Vercel builds `main`; merges land through pull requests with CI green.
- Migrations are applied **by hand**, in order, in the Supabase SQL editor: dev first, then prod. Each migration
  ends with its insert into the `schema_migrations` ledger (0031); `npm run gate:migrations [-- --prod]` checks files
  vs ledger vs the live schema, and `node scripts/gates/verify-migrations.mjs --ledger-line <file>` prints the
  ledger lines for a new migration.

## Docs

- [`notes/ARCHITECTURE.md`](notes/ARCHITECTURE.md): current code map.
- `notes/`: design notes and plans per feature; `notes/archive/`: superseded docs (the June 2026 architecture
  design, the v1 API reference, the market-types plan, the June 2026 audit).
- `METHODOLOGY.md`: how the numbers are computed.

## v1 archive (GitHub Pages)

GitHub Pages serves `docs/`: `index.html`, `note.html` and the static JSON under `docs/api/v1/`. They are the frozen,
resolved SpaceX record from v1 (the public provenance anchor) and nothing regenerates them. The v1 API reference is
[`notes/archive/API.md`](notes/archive/API.md).
