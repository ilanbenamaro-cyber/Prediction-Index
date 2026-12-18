# Prediction Index

A trader-edge product for Polymarket: guaranteed contradiction edges and statistical calibration signals,
each linked to Polymarket and re-checkable in the browser, on top of a verified-data core. Every served
number is isotonic-adjusted, firewall-checked, schema-validated and sha256-hashed by `core/` on the backend.

It began as a single-market tracker for Polymarket's **"SpaceX IPO closing market cap above ___?"** market
(v1). That record is resolved and frozen; see "v1 archive" below.

---

## Stack

- **App:** Next.js (App Router) + TypeScript on Vercel; crons in `vercel.json`.
- **DB/auth:** Supabase (migrations in `supabase/migrations/`, applied by hand).
- **Data sources:** Polymarket gamma (metadata) and CLOB (prices). No auth required for either.

## Code map

| Path | What lives there |
|---|---|
| `core/` | formulas and the pipeline (pure) |
| `lib/` | server I/O, cache, history, compute orchestration |
| `app/`, `components/` | the UI |
| `scripts/gates/` | live verify gates (`npm run gate:<name>`; exit 0 pass / 1 fail / 2 not run) |
| `scripts/ops/` | operator tools (dry by default; `--apply` to write) |
| `scripts/dry/` | read-only dry runs and measurements |
| `scripts/dev/` | dev-only seeds, the `predev` guard, test hooks |
| `test/` | the hermetic `node --test` suite (no env, no network) |

## Local development

```bash
npm ci
npm test                 # hermetic suite, includes the SpaceX parity gate
npx tsc --noEmit
npm run dev              # one dev server only (the predev guard refuses a second)
rm -rf .next && npx next build && npx next start -p <port>
```

Environment variables are documented in `.env.example`.

## v1 archive (GitHub Pages)

- URL: **https://ilanbenamaro-cyber.github.io/Prediction-Index/**
- GitHub Pages serves `docs/` from `main`: `docs/index.html`, `docs/note.html` and the static JSON API under
  `docs/api/v1/` (see `API.md`). These files are the frozen, resolved SpaceX record (the public provenance
  anchor). Nothing regenerates them; the v1 pipeline that produced them was deleted in 2026-12 and git history
  keeps it.

## Methodology

See `METHODOLOGY.md`.
