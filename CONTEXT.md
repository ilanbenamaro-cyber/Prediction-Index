# CONTEXT — polymarket-tracker (Prediction Index)

An institutional prediction-market data product. It turns public Polymarket markets into trustworthy,
verifiable signals for a quant audience: every served number is isotonic-adjusted, firewall-checked,
schema-validated and sha256-hashed by `core/` on the backend, and it never shows a fabricated number.
It began as a single-market SpaceX IPO tracker (v1, validated with a hedge fund). Since 2026-06-17 it has
been a hosted multi-market product with accounts, watchlists, history, and five market shapes. GitHub repo:
`ilanbenamaro-cyber/Prediction-Index` (PUBLIC; the old polymarket-tracker URL redirects). Folder moved into
ai-workspace 2026-12-01; it is its own git repo, so run git as `git -C Projects/polymarket-tracker …`.

## Resume here (updated 2026-12-01)

- **Last done:** shipped the plausibility monitor. PR #16 was merged @ `07cae79` (operator UI merge, verified with
  `gh`). It has 15 rules R1–R15 in `lib/plausibility.mjs`, the gate `scripts/verify-plausibility.mjs --prod`
  (read-only, exit 0/1/2), and the survey `scripts/survey-plausibility.mjs`. The approved rules are in
  `docs/2026-12-plausibility-monitor-rules-review.md`. Gates: 602/602 tests · tsc 0 · clean build. Prod gate: PASS
  (1 AMBER, the LeBron stuck transition). Replaying the rules at 2026-09-13 06:00 UTC gives 8 REDs, so they would
  have caught the September outage.
- **Next step:** start the **rescope brainstorm** in a fresh session (the superpowers brainstorming skill). The owner
  wants "a Bloomberg for prediction markets", a top-tier quant resource, not a dashboard. Proposed layers: depth
  (per-market) → breadth (cross-market, track record) → access (feeds/API). The open question to ask first: **who
  is the first real user of the new version, and what would make them say "I can't work without this"?** The
  constraints raised: Polymarket is the only venue; only 7 markets are watched, with 2 snapshots a day; there are
  38 resolved prod markets, enough to start a calibration track record; the trust layer is the moat.
- **Blockers:** none technical. The plausibility gate has no alert channel yet (owner to choose: a daily email via
  `email.js`, or a scheduled GitHub Action). This wrap-up branch `chore/wrap-up-2026-12-01` is unpushed; it needs
  the owner's OK, then a PR.

## Stack & deploy

- **App:** Next.js (App Router) + TypeScript on **Vercel**. `vercel.json` crons hit `/api/snapshot` at
  `0 2 * * *` and `0 18 * * *` UTC (Pro plan). Polymarket gamma (metadata) and CLOB (prices) are the only data
  sources. There is no secondary-market data.
- **DB/auth:** **Supabase**. Dev project ref `dxoyxjxcfbgygvjvrrfk`; prod ref `pcmdavmstcwxjpmpmhce`.
  `.env.local` points to dev. `.env.prod` (gitignored) is read only by operator scripts' `--prod` flag, and
  `scripts/operator-env.mjs` prints the target ref and refuses mismatches. Migrations `supabase/migrations/0001…0016`
  (+ `_down`) are applied to dev AND prod as of 2026-08-04.
- **CI:** `.github/workflows/ci.yml`, the `hermetic-tests` job (`node --test` + `tsc --noEmit`, zero env or
  secrets), is a REQUIRED check on `main`. Live `scripts/verify-*` gates stay operator-run.
- **Legacy v1:** `update.yml` (GitHub Actions snapshot every 2h) + GitHub Pages `docs/api/v1/` serve the frozen
  resolved SpaceX record. pm2 was decommissioned; never re-add it. A stopped, stale
  `polymarket-tracker` pm2 entry still points at the old `~/Polymarket-tracker` path (owner to remove:
  `pm2 delete polymarket-tracker && pm2 save`).
- **Code map:** `core/` holds formulas and pipeline (pure). `lib/` holds server I/O, cache, history and compute
  orchestration. `app/` + `components/zones/` hold the UI (rail / detail / search). `scripts/` holds verify gates
  and operator tools. `test/` holds the hermetic suite.

## Locked decisions (live, most important first)

| # | Decision | Why |
|---|---|---|
| D1 | **Tier-1/Tier-2 firewall.** Market-derived outputs live under `derived`; assumption-based ones live only under `derived.scenarios`, each with a sourced `assumptions[]`. `validate.js` fails the build otherwise. | A quant trusts Tier 1 *because* assumptions are quarantined. |
| D2 | **`raw_inputs` + hash recipe are FROZEN.** The SpaceX record (`raw_sha256` `c1be52e4…b89003`) is the immutable provenance anchor, guarded by `test/phase1-spacex-parity.test.js`. Never edit the parity fixture to pass. | Every archived record stays independently verifiable. |
| D3 | **One source of truth.** `core/` owns every formula; renderers only format stored values. No market literal in `core/` (config-driven `core/markets/*.json`). | Duplicate formulas drift. |
| D4 | **CLOB midpoint is the source of record.** Gamma `outcomePrices` is a lagging cross-check, and settlement truth only under `uma='resolved'`. | One canonical input. |
| D5 | **Witness principle (1.12.0).** A CLOB scalar is an observation only with its structural witness: a two-sided book for a midpoint, a buy/sell `side` for a last trade. Otherwise it returns null and is skipped, never substituted. | CLOB fabricates 0.5 on empty books and side-less trades. |
| D6 | **Settled-leg pricing chain (1.10.0, `priceLeg`).** SETTLED → its own settled price; PENDING → last_trade, never midpoint; OPEN → midpoint only over a live two-sided book. | A dead book's midpoint is never truth. |
| D7 | **Resolved = settled truth (1.11.0).** A RESOLVED transition APPENDS a new settled record via `resolveTransition`. Freeze is a loud, degraded fallback only. `writeRecord` throws on a silent upsert no-op. SpaceX is grandfathered. | The old freeze was a silent no-op that looped forever. |
| D8 | **Lifecycle OPEN → CLOSED_PENDING → RESOLVED**, classified from gamma meta BEFORE any CLOB call, never from `active`/`endDate`. Notifications fire only on RESOLVED. | Resolved markets return no midpoints, and UMA can lag or be disputed. |
| D9 | **`/api/market` is `Cache-Control: no-store`.** Supabase is the cost layer; the per-call resolution probe is the correctness layer. | Edge caching replays stale OPEN records. |
| D10 | **Cache and secrets boundary.** `lib/cache.mjs writeRecord` is the ONLY cache writer and takes only `validateRecord`-passed records. The service-role key is server-only; RLS on with no anon policies. | No unvalidated data, no leaked write key. |
| D11 | **5 shapes** (binary / survival / bucket_pmf / directional_touch / categorical), classified from question text BEFORE any threshold parse. A new shape = fetcher + builder + schema branch + route. | Forcing shapes through survival produced plausible-but-wrong numbers. |
| D12 | **Survival requires ALL legs $-worded.** Mixed boards are `'unsupported'` (typed 422, no write), never categorical. Don't add verbs or branches for unobserved wording. | Honest-and-blank beats confident-and-wrong. |
| D13 | **Exclusivity guard (1.8.0/1.9.0).** Every categorical board is assessed before de-vig; nested / non-exclusive / ambiguous degrade to raw. The safety property is the BRANCH ORDER; any reorder must re-run the 5 RT tests. | The de-vig fabricated probabilities on ~56% of boards. |
| D14 | **Confidence = RELIABILITY + LIQUIDITY**, combined worst-of. Book depth uses the dominant leg's depth. Missing halves are never backfilled. Tuning constants were red-teamed 2026-06-30; re-survey before trusting them long-term. | A quant must know which problem a market has. |
| D15 | **New `derived` fields are omit-when-absent or computed display-side.** Never add an always-present key. | Parity Gate 2 deep-equals all of `derived`. |
| D16 | **Never fabricate.** Sub-minimum series show `{status:'collecting'}`; calibration is a scaffold only, with no Brier score before resolution. | Trust product. |
| D17 | **Browse = served-but-not-watchlisted (derived, no column).** Cron scope reads the watchlist tables only. Browse GC is operator-run (`gc-browse-markets.mjs`); browse data is cache. | Bounded cron growth. |
| D18 | **History backfill** from CLOB `prices-history` `fidelity=1440`, keyed by UTC date. Confidence is capped at MEDIUM. Cron rows take precedence (an insert conflict is a no-op). | Analytics from day one, labelled reconstructed. |
| D19 | **Gate exit contract:** 0 = all passed, 1 = real failure, 2 = not-run-by-design + recipe. Keep the GATE INVENTORY current (archived primer). | An unknown gate rots into a false known-red. |
| D20 | **Fail LOUD.** Every tool that deletes, skips or classifies fails loudly; a green gate proves only what it asserts, so also assert that a guard points at something real. | Every real finding sat beneath a green surface. |
| D21 | **Invites:** validate in the hook, consume in the trigger. The state machine is RLS + a column-level grant. `is_org_member`/`shares_org` are the choke points. Migrations 0012–0014 travel together. | A code is never burned by a failed signup. |
| D22 | **Versioning:** methodology, schema and assumptions semver independently. A contract-shape change bumps `schema_version`, even for a relaxation (→ 2.1.0). | A version that never moves is not a signal. |
| D23 | **LEDGER design:** split signal bar (reliability over liquidity), colour = meaning (blue never on data), 0 radius, IBM Plex Mono for data, headline → trust band → content. | Institutional-terminal language. |
| D24 | **Detail history reads use `readHistoryLean`.** `readHistory` keeps full records for the provenance re-hash. | Fetch only what's displayed. |
| D25 | **Merges go through PRs with CI green, via `gh pr merge N --merge`.** The operator's GitHub UI clicks failed to land 3× (PR #16's landed, 2026-12-01); always verify with `gh pr view N --json state,mergeCommit`. | `main` is protected; phantom merges happened. |
| D26 | **Plausibility monitor = a read-only gate, rules R1–R15 (approved 2026-12-01).** Pipeline + cron-clock rules (R1–R6) are prod-only (dev has no cron); ledger and jump rules look back 72h only; browse records are INFO-only, because serve-time recompute protects them; RED = exit 1. Thresholds come from one survey of 7 watched markets, so re-survey before tuning. | The September outage (2026-09-04→09-14) went unseen; a ledger nobody reads is not a monitor. |

## Hard rules

- `rm -rf .next` before any verification run. Never run `next build` while `next dev` runs. Keep ONE dev server
  (the `predev` guard enforces it).
- Use a fresh, never-used port for verification servers. A stale build or browser cache has produced false greens here.
- Before any SQL or DB-writing script, confirm the Supabase target (dev `dxoyxjxc…` vs prod `pcmdavms…`). Prod
  mutations follow dry-run → show output → owner names the action → `--apply`.
- Never alter the frozen SpaceX record (`markets.id` = `spacex-ipo-closing-market-cap-above`); its `raw_sha256`
  is the provenance anchor.
- After ANY `core/` or pipeline change: the full `node --test` (includes parity 4/4) + `tsc --noEmit` + a clean build.
- Any UI change gets a visual Playwright check (0 console errors).
- Work on a branch; merges are `--no-ff` (now PR merge commits via `gh`). Commit per step. Never push or open a PR
  without the owner's OK.
- Survey → prose rule → owner approval → implement. Instrument first; degrade to honest, never to fabricated.
- Do not re-watchlist `next-openai-model-arena-debut-685` or `strc-hits-100-by-20260618001620693` on dev:
  no honest shape exists until the time-CDF EPIC.

## Gotchas (max 15)

1. A new table does NOT reliably grant `service_role` (prod 42501 on `cron_runs`). Put explicit grants (table + sequence) IN the migration, then verify-after-apply on dev AND prod with a real write/read.
2. `REVOKE … FROM PUBLIC` strips `authenticated`'s implicit EXECUTE. Dev and prod default privileges differ, so dev passing proves nothing; test with a real non-owner session.
3. CLOB fabricates: `/midpoint` returns 0.5 over an empty book; `/last-trade-price` returns `{"price":"0.5","side":""}` for bookless tokens. The side and the book are the tells, never the price.
4. Gamma `outcomePrices` on an OPEN leg mirrors live prices. Gamma per-leg `endDate` can be stale or tied. A leg with no `clobTokenIds` must be dropped (guarded by `parseClobTokenIds`).
5. Two `next dev` on one `.next` wedges every route. Recover: `pkill -f "next dev"; pkill -f next-server; rm -rf .next; npm run dev`.
6. Caching masquerades as a logic bug: a stale `.next`, an http.server browser cache, a Vercel edge replay (`x-vercel-cache: HIT`). Suspect caches before code.
7. A breaking `derived` reshape has THREE artifact surfaces: code/fixtures, committed `docs/api/v1/` files, and stored DB records, above all RESOLVED rows no cron recomputes. Re-seed or census them.
8. `ignoreDuplicates` upserts are insert-or-nothing: a "re-seed" over an unchanging key silently no-ops. Re-read the row to confirm a write landed.
9. A Postgres view's `select *` is frozen at create time: `CREATE OR REPLACE VIEW` + `notify pgrst, 'reload schema'` in the same migration. Views need `security_invoker = on`, and DROP+CREATE resets grants.
10. Bearer-authed routes (`/api/snapshot`, `/api/backfill`) must be excluded from the session-auth middleware, or they redirect to /login with a 200.
11. Synthesized records: never invent an enum value (no `tier:'RESOLVED'`). `Number(null) === 0`, so guard null before coercing. `raw_inputs` has a schema-wide `minItems:1`.
12. Anything that protects the frozen record BY ID uses the event slug, not config id `spacex-ipo-market-cap`. Add a gate check that a pinned id exists.
13. `verify-history` needs a running server and its positive path runs a REAL snapshot batch, so dev only. `verify-phase2-binary` fixtures are live gamma markets: check gamma before suspecting code. `verify-plausibility` exits 1 on dev by design (dev watched records are pre-1.12.0, no cron); judge it on `--prod`.
14. `prices-history`: only `fidelity=1440` returns full depth. Align legs by UTC date, not raw `t`; send a User-Agent. History rows can't distinguish bucket from survival (`fineKind`).
15. Playwright: `browser_close` drops the auth session; `fullPage` misses the detail pane (scroll it); screenshots can hit the 5s cap (use in-page html-to-image). Scope DOM queries to `[data-zone="detail-view"]`.

## Verification commands

```bash
npm test                      # node --test, hermetic: 573/573 incl. SpaceX parity 4/4
npx tsc --noEmit              # 0 errors
rm -rf .next && npx next build && npx next start -p <fresh-port>   # there is no "start" npm script
npm run dev                   # predev guard blocks a 2nd server (DEV_GUARD=off bypasses)
# live gates (operator-run; exit 0 pass / 1 fail / 2 not-run + recipe), with dev env loaded:
set -a; . <(sed 's/^export //' .env.local); set +a; export SUPABASE_ANON_KEY="$NEXT_PUBLIC_SUPABASE_ANON_KEY"
node scripts/verify-phase2b-isolation.mjs   # THE RLS regression proof; red = P0, re-run after any auth change
node scripts/verify-invite-flows.mjs        # 45 checks; also verify-phase2b-auth / -watchlist, verify-2c*, verify-gc-browse
BASE_URL=http://localhost:<port> node scripts/verify-history.mjs   # needs server + CRON_SECRET; DEV ONLY
node scripts/verify-plausibility.mjs --prod   # monitor R1–R15, READ-ONLY; dev skips R1–R6 (no cron there)
```

The full gate table (runs-where, live-API dependency, "if red, check first") is in the archived primer.

## Known debt / open threads

- ⚠ Plausibility gate: no alert channel yet (REDs are seen only when someone runs it). The original July
  design report was lost; the 2026-12 survey rebuilt it (see `docs/2026-12-plausibility-monitor-rules-review.md`).
- ⚠ `nba-lebron-james-next-team` (prod, browse): `markets` = resolved but latest snapshot is OPEN (R7 AMBER).
  Remediate with dry-run → owner OK → apply.
- ⚠ Backfill `prices-history` swings: daily |Δ| up to 0.94 (cron max 0.34), e.g. the Senate board flipping
  0.5 ↔ 1.0 in May 2026. Investigate before pre-watch history feeds narration.
- ⚠ Prod `cron_runs` #72 (2026-09-08 18:00) is a stale `status='started'` orphan from the September outage (history only).

- ⚠ The time-CDF / competing-vs-cumulative EPIC is unbuilt. Deadline-nested ("hit $X by date₁…ₙ") and
  threshold-nested boards have no honest shape; `[shape-tripwire]` warns are the instrument. This is the
  biggest product opportunity found.
- ⚠ Plausibility monitor: 8 signatures surveyed and banked, awaiting rule approval. Includes the meta-signature
  "a ledger that should have rows but is empty".
- ⚠ The INC 8 live proof (backfill fan-out through the new configured base) awaits its next natural subject.
- ⚠ Parked: laso unit-collision rung order; `TOUCH_RE` `.some()`; BUCKET_RE requires the literal "between";
  touch `boundLabel` hardcodes `$`; `nullif(lower(email),'')` hook hardening at the next auth migration;
  methodology.json publish drift-check; hermetic fixture for verify-phase2-binary; GC v2 single-transaction delete.
- ⚠ Legacy: the 55 root screenshots moved to `docs/screenshots/`; `MARKET-TYPES-PLAN.md` and
  `AUDIT-2026-06-25.md` are historical.

## Archive

The full pre-2026-12 notes live in `docs/archive/workflows-2026-08/`: `primer.md` (1,589 lines: DIRECTION log +
GATE INVENTORY), `decisions.md` (1,142), `gotchas.md` (967), and `_shared/` (the 2026-07-13 handoff). Read the
relevant entry there before changing anything a decision above touches. Where sources conflicted, the newest
won: the primer's last DIRECTION entry says methodology 1.12.0, but `core/methodology.json` is at 1.14.0.
