# CONTEXT — polymarket-tracker (Prediction Index)

A trader-edge product for Polymarket ("a Bloomberg for prediction markets", D27) on a verified-data core: every served
number is isotonic-adjusted, firewall-checked, schema-validated and sha256-hashed by `core/`, and nothing is fabricated.
Home = Opportunities: guaranteed contradiction edges + statistical calibration signals, each linked to Polymarket and
re-checkable in the browser. Began as a single-market SpaceX IPO tracker (v1, validated with a hedge fund); hosted
multi-market product since 2026-06-17 with accounts, watchlists, history and the shape registry (`core/shapes/index.js`).
Repo `ilanbenamaro-cyber/Prediction-Index` (PUBLIC; the old polymarket-tracker URL redirects). Its own git repo inside
ai-workspace: run git as `git -C Projects/polymarket-tracker …`. Code map: `notes/ARCHITECTURE.md`; setup: `README.md`.

## Resume here (updated 2026-12-20)

- **Last done:** enhancement plan LIVE on prod: PR #44 (merge `bed3543`) + PR #52 (0034, `bdc745d`); prod SQL 0023→0034
  applied and verified (ledger 34/34, grants 36/36); every prod gate PASS (edges, scores, calibration + crosscheck,
  plausibility 0 RED, grants, migrations); score backlog cleared (311 scored), calibration rebuilt (bins `36c3cfa3…`, 0 live
  signals as D42 predicts); `/api/health` green except snapshot (first new-code run 18:00 UTC, not yet seen).
- **Next step:** after >= 1 day of prod with 0 `Content-Security-Policy-Report-Only` console messages across every route,
  merge the held branch `feat/csp-enforce` (rollback: `FLAG_CSP_ENFORCE=off` + redeploy); first confirm `snapshot` is ok
  in `/api/health`.
- **Blockers:** owner: Supabase Pro before **2027-01-10** (O1; crons ≈ 188 MiB/day ≈ 5.5 GiB/mo, still over Free),
  revoke the leaked token (O2), Dependabot alerts (O3), $1 fee fill (O4), legal review before any public flag (O5),
  domain (O6), the O8 data fixes. Queue + detail: `.private/2026-12-owner-queue-active.md`.

## Stack & deploy

- **App:** Next.js 15.5 + TypeScript on **Vercel** (Pro), builds `main`; crons in `vercel.json` (list in `notes/ARCHITECTURE.md`).
  2026-12-06: universe P95 59 s / 1.11 of 2.05 GB, scan P95 16 s. Data: gamma, CLOB, data-api only.
- **Edge screener:** universe (gamma → `core/edges/structure.js`, gzip chunks) + scan (books → `detect.js` → `edges_current`,
  append-only `edge_events`, insert-once `edge_anchors`); aborted runs 503. `notes/2026-12-edge-screener-design-active.md`.
- **Calibration** (prod since 2026-12-07, `CALIBRATION_SCAN=on`): samples → RPC `calibration_aggregates()` → versioned
  bins (daily refresh; 503 `no_watermark` before a full backfill); scan confirms candidates on real books after the edge
  write. `notes/2026-12-calibration-design-active.md`, run log `notes/2026-12-calibration-phase2-plan-active.md`.
- **Record** (D35): `/api/score` → insert-once `signal_scores` → `/track-record`. **Time-CDF** (D37): `core/timing/` →
  `core/deadline-cdf.js`. **UI** (D31): routes in `notes/ARCHITECTURE.md`; state in the URL.
- **DB/auth: Supabase.** Dev ref `dxoyxjxcfbgygvjvrrfk`, prod `pcmdavmstcwxjpmpmhce`. `.env.local` = dev; `.env.prod`
  (gitignored) only via operator `--prod` (`scripts/operator-env.mjs` prints the target, refuses mismatches).
  Migrations `supabase/migrations/0001…0034` (+ `_down`) applied by hand in order, dev then prod; all applied on both
  (2026-12-20). Ledger 0031 `schema_migrations`; every later migration ends with its ledger insert (`verify-migrations --ledger-line`).
- **CI:** `ci.yml` `hermetic-tests` REQUIRED on `main` (steps in README; zero secrets, SHA-pinned). Live gates operator-run.
- **Legacy v1:** Pages serves `docs/` (frozen SpaceX record, provenance anchor); v1 pipeline deleted 2026-12. pm2 is gone
  (never re-add); owner removes the stale entry: `pm2 delete polymarket-tracker && pm2 save`.

## Locked decisions (rule — why — where the detail lives)

Pre-2026-12 rows (D1–D26) detail: `notes/archive/workflows-2026-08/decisions.md`. Newest source wins on conflict.

| # | Decision | Why |
|---|---|---|
| D1 | **Tier-1/Tier-2 firewall:** market-derived under `derived`; assumption-based only under `derived.scenarios` with sourced `assumptions[]`; `validate.js` fails otherwise. | Tier 1 is trusted because assumptions are quarantined. |
| D2 | **`raw_inputs` + hash recipe FROZEN.** SpaceX `raw_sha256` `c1be52e4…b89003` is the anchor (`test/phase1-spacex-parity.test.js`); never edit the fixture to pass. | Archived records stay verifiable. |
| D3 | **One source of truth:** `core/` owns every formula; renderers format stored values; no market literal in `core/` (`core/markets/*.json`). | Duplicates drift. |
| D4 | **CLOB midpoint is the source of record;** gamma `outcomePrices` is a lagging cross-check, settlement truth only under `uma='resolved'`. | One canonical input. |
| D5 | **Witness (1.12.0):** midpoint needs a two-sided book, last trade a `side`; else null, never substituted. | CLOB fabricates 0.5. |
| D6 | **Settled-leg pricing (1.10.0, `priceLeg`):** SETTLED → settled price; PENDING → last_trade; OPEN → midpoint over a live two-sided book. | A dead book's midpoint isn't truth. |
| D7 | **Resolved = settled truth (1.11.0):** RESOLVED appends a settled record; freeze is a loud fallback; `writeRecord` throws on a silent no-op. | Old freeze looped silently. |
| D8 | **Lifecycle OPEN → CLOSED_PENDING → RESOLVED** from gamma meta before any CLOB call (never `active`/`endDate`); notify only on RESOLVED. | UMA lags; resolved markets have no midpoints. |
| D9 | **`/api/market` is `no-store`;** Supabase is the cost layer, the per-call probe the correctness layer. | Edge caches replay stale records. |
| D10 | **Cache/secrets:** `writeRecord` is the only cache writer (validated only); service-role key server-only; RLS on. | No leaked key. |
| D11 | **Shapes = the registry** `core/shapes/index.js` (order = precedence), classified from text before any threshold parse; new shape = one file + one line + schema branch. | Forcing survival gave wrong numbers. |
| D12 | **Survival needs ALL legs $-worded;** mixed boards are `unsupported` (typed 422, no write); no verbs/branches for unobserved wording. | Honest-and-blank beats confident-and-wrong. |
| D13 | **Exclusivity guard:** categorical boards assessed before de-vig; nested/ambiguous → raw; safety = BRANCH ORDER (reorder → re-run 5 RT tests). | De-vig faked ~56% of boards. |
| D14 | **Confidence = RELIABILITY + LIQUIDITY,** worst-of; dominant-leg depth; constants need a re-survey. | Name the problem. |
| D15 | **New `derived` fields omit-when-absent** or display-side. | Parity Gate 2 deep-equals `derived`. |
| D16 | **Never fabricate:** sub-minimum series = `{status:'collecting'}`; no Brier before resolution. | Trust product. |
| D17 | **Browse = served-but-not-watchlisted;** crons read watchlists only; GC operator-run. | Bounded crons. |
| D18 | **History backfill** from price history, daily UTC keys, confidence ≤ MEDIUM, cron rows win conflicts. Source per D40. | Analytics from day one, labelled. |
| D19 | **Gate exit contract:** 0 pass, 1 fail, 2 not-run + recipe; keep the gate inventory current. | Unknown gates rot into false reds. |
| D20 | **Fail LOUD:** tools that delete/skip/classify fail loudly; assert guards point at something real. | Findings hid under green surfaces. |
| D21 | **Invites:** validate in the hook, consume in the trigger; `is_org_member`/`shares_org` choke points; 0012–0014 together. `notes/design/self-service-invites-design.md`. | No burned codes. |
| D22 | **Versioning:** methodology, schema, assumptions semver independently; any contract-shape change bumps `schema_version`. | A version that never moves is no signal. |
| D23 | *(superseded by D31)* LEDGER design: split bar, colour = meaning, 0 radius, Plex Mono. | Terminal look. |
| D24 | **Detail history reads use `readHistoryLean`;** `readHistory` keeps full records for re-hash. | Fetch only what's shown. |
| D25 | **Merges via PRs with CI green, `gh pr merge N --merge`,** verified with `gh pr view N --json state,mergeCommit`. | UI merges failed 3×. |
| D26 | **Plausibility monitor:** read-only, R1–R16; cron rules prod-only; RED = exit 1. `notes/2026-12-plausibility-monitor-rules-review.md`. | Sept outage went unseen. |
| D27 | **Edge Screener = trader-edge product (owner 2026-12-01):** retail first; guaranteed edges (ph1) + calibration (ph2) + signal record (ph3). `notes/2026-12-edge-screener-design-active.md`. | "Best data → profitable traders". |
| D28 | **Tradable = locked-in at executable asks:** each leg a real ask with depth; fee `rate·p·(1−p)` (taker-only, exponent 1; else unknown → untradable) under the worst of two models (USDC or shares, legs topped up; `notes/2026-12-fee-model-active.md`); reasons `fee_unknown` > `past_end_date` > `resolution_disputed` (6.4, UMA; rows without `resolutionRule` replay the old order) > `deadline_unverified` > `below_min_order` > `net_not_positive`; stale > 3 min never; deadline pairs via D33/D36. | A wrong "guaranteed" costs money. |
| D29 | **Classifier text-only, reject-first:** threshold = survival shape + same-direction wording + one `$` + identical endDate/template; touch/negation/cross/persistence/mixed granularity → null; exclusive = `negRisk`, NO side only. `notes/2026-12-edge-screener-phase1-plan-review.md`. | 1,750 bogus touch edges. |
| D30 | **Two-speed scan, compact chunked universe:** universe ≤ 45 min or scan refuses; gzip chunks + pointer, cached by version; edge tables deny-all RLS; events/anchors append-only (0019); anchor = earliest `opened`. `notes/2026-12-edge-spike-findings-review.md`. | Full scan ≈ 115 s; a 39 MB row failed. |
| D31 | **UI (owner 2026-12-07):** Opportunities home; green guaranteed / amber statistical / red stale; headline = best single tradable edge ≥ $1, never a total or mix; < $1 hidden; stale never green. `notes/2026-12-ui-overhaul-design-active.md`. | Shared legs make totals lie. |
| D32 | **Calibration strict (C1–C7):** Yes/No; resolved ≥ 2023, ≥ $10k; no look-ahead; n ≥ 200 per half and the bias repeats after 2025-07-01; Wilson bound beats ask + fee, ≥ 24 h; knobs in `core/calibration/config.json` (hashed into bins). Calibration design note. | 216 bins → ~12 false biases. |
| D33 | **Deadline allow-list:** each leg's one "resolve to Yes if" sentence = window from creation to its date, no persistence/as-of/negated/aggregate words or external rules, no above/below in questions, legs created ≤ 10 min apart; else `deadline_unverified` (re-run by `verify-edges`). `notes/2026-12-deadline-allowlist-design-review.md`. | Rules show nesting. |
| D34 | **Calibration direction guard (C8):** YES only in an `over` bin, NO only in `under`; enforced in `detectCalibration`, `findCandidates`, `verify-calibration`. Calibration design note. | 2 of 2 early signals opposed their bin. |
| D35 | **Signal record:** counted = tradable at open, ≥ $1; scored at first counted moment; write-once; clean 1/0 else void; no totals; bad rows stay excluded; behind login. `notes/2026-12-signal-record-design-active.md`. | No cherry-picking. |
| D36 | **Deadline "by" form:** allow-listed event verb; non-default "No" override, void-type outcome (R-A) or close/end-of-date (R-B) rejects. `notes/2026-12-deadline-by-rule-design-review.md`. | Doubt rejects. |
| D37 | **Time-CDF:** curve only on nesting PROVEN from text (largest group passing `deadlinePairVerified` both ways, sticky); 11:59 PM ET; no extrapolation; breaks > 0.5 pp shown. `notes/2026-12-time-cdf-design-active.md`. | Unproven nesting fabricates. |
| D38 | **Process + security:** `/api/market` needs session or bearer; exact-match exemptions; headers in `next.config.mjs`; 5xx = `{error:'internal', ref}`; roles = `lib/verify-grants-checks.mjs`; docs in `notes/`; `next` pinned; executor → local `enh/integration`. | Public repo. |
| D39 | **Withhold (1.17–1.19):** survival = one `$`/leg, one template, distinct thresholds; no mean if > 20% open-tail mass; bucket mass ∉ [0.8, 1.25] → raw; lone bid/ask = bound. | Tail mean = assumption. |
| D40 | *(rating superseded by D42)* **Calibration inputs:** data-api `/v2/prices-history`, 00:00 UTC points; bins > 48 h suppress, > 30 h RED. | Stale or far-from-mean bins rate the wrong price. |
| D41 | **Ops reads:** `/track-record` reads scores + `signal_score_display` only; keyset projections; cron lease + heartbeat (0026); public `/api/health`. | Unbounded reads stalled. |
| D42 | **Calibration v2 (PR 4.1, quant-v2 note):** 20 fine bands in SQL (0032); tails ≤ 0.2¢/≥ 99.8¢ excluded and never rated; cluster-robust Wilson; status changes only on the 1st (flips logged; missed review RED); guard ½ band. | Wide bands rated asks by a mean they never had (prod: 142 → 0 signals). |
| D43 | **Fees and carry (PRs 4.2–4.4, fee-model note):** worse of two fee models with top-up sizing; headline needs annualized ≥ user hurdle (4%/yr, `?hurdle=`); dust hidden; exposures grouped, never summed. | One instruction guaranteed under both fee models. |
| D44 | **Quote quality (PRs 4.5–4.7):** liquidity from book depth ±1¢/±5¢; "as of" by every price; spread-weighted PAVA (not SpaceX); window bounds + hazard; record CIs, "Too early to call" below n 30. | Tiers must match what can be filled. |
| D45 | **Design system (Phase 5, design-system note):** 10.2 tokens test-enforced (contrast floors, no literals); green/amber = kind only, red = loss/error, blue = interactive, all else neutral chips/meters (grep-enforced); server-rendered SVG chart kit (d3 pure, never in the browser) with summaries, keyboard stepping and data tables; `/dev/gallery` (fixtures, `UI_GALLERY=on` only) is where UI is checked without sign-in; nonce CSP in Report-Only. | One visual language; trust rules survive the redesign. |
| D46 | **Product surface (Phase 6):** public static `/welcome`, `/how-it-works`, `/terms` (draft, O5), footer disclaimer everywhere; public `/track-record` only behind `FLAG_PUBLIC_TRACK_RECORD` (off); in-app alerts from the same tradable predicate (0033; email/Telegram dormant); CSV exports from cached reads; UMA "disputed" legs untradable (`resolution_disputed`); gated `/api/*` answers 401; password reset at `/reset-password`. Enforced CSP waits on prod observation (`feat/csp-enforce`). | Grow without publishing live signals or claims before legal review. |

## Hard rules

- `rm -rf .next` before any verification run. Never `next build` while `next dev` runs. ONE dev server (`predev` guard).
- Fresh, never-used port for verification servers (stale build or browser cache gave false greens).
- Confirm the Supabase target (dev `dxoyxjxc…` vs prod `pcmdavms…`) before any SQL or DB-writing script. Prod
  mutations: dry-run → show output → owner names the action → `--apply`.
- Never alter the frozen SpaceX record (`markets.id` = `spacex-ipo-closing-market-cap-above`).
- After ANY `core/` or pipeline change: full `node --test` (parity 4/4) + `tsc --noEmit` + a clean build.
- Any UI change gets a visual Playwright check (0 console errors).
- Work on a branch; PR merge commits; commit per step. Never push or open a PR without the owner's OK.
- Survey → prose rule → owner approval → implement. Instrument first; degrade to honest, never to fabricated.
- Do not re-watchlist `next-openai-model-arena-debut-685` or `strc-hits-100-by-20260618001620693` on dev.

## Gotchas (max 15)

1. New tables don't reliably grant `service_role` (prod 42501): explicit table + sequence grants IN the migration, verify on dev AND prod. Write probes on append-only tables are PERMANENT: probe deletes against a missing row.
2. `REVOKE … FROM PUBLIC` strips `authenticated`'s EXECUTE and Supabase grants anon/authenticated directly: revoke from `public, anon, authenticated`. Dev and prod default privileges differ.
3. CLOB fabricates: `/midpoint` 0.5 on empty books; `/last-trade-price` `{"price":"0.5","side":""}` bookless. Side and book are the tells. `/books` asks arrive DESCENDING as strings; 37% empty; batch ≤ 500.
4. Gamma: `endDate` ≠ resolution time; drop legs without `clobTokenIds`; some closed pages 500 at `limit=100` (use 20); `/markets?id=` closed only with `closed=true`; ~74% settle via `resolutionStatus`; keyset `limit` > 50 needs gzip.
5. Two `next dev` on one `.next` wedge every route (`pkill -f next-server; rm -rf .next`). Suspect caches first (`.next`, browser, `x-vercel-cache`, 15-min record cache). Work in `.worktrees/<name>` (copy `.env.local`).
6. A breaking `derived` reshape has THREE surfaces: code/fixtures, committed `docs/api/v1/`, stored DB records (RESOLVED rows never recompute). Never invent an enum; `Number(null) === 0`.
7. PostgREST traps: `ignoreDuplicates` upserts silently no-op (re-read); a view's `select *` freezes at create time (`CREATE OR REPLACE VIEW` + `notify pgrst`); views need `security_invoker = on`; reads AND set-returning RPCs cap at 1,000 rows (stable order + `count:'exact'`); multi-MB jsonb writes 520 (chunk). A `.mjs` is typed only by a sibling `.d.mts`.
8. Bearer routes must be exempt from session middleware (`lib/cron-route-status.mjs`, exact match) or they 200-redirect to /login.
9. `gate:history` runs a REAL snapshot (dev only); `gate:plausibility` exits 1 on dev by design. Dev has no cron: run `/api/universe` then `/api/scan` locally with `CRON_SECRET` first. `--prod --apply` may be classifier-blocked → ask the owner.
10. Price history only via `lib/ingest/price-history-v2.mjs` (D40): 1-day buckets are NOT equivalent; terminal ticks have width-dependent timestamps; unknown token = 200 + empty; send a User-Agent.
11. UI checks: built-in browser on a local `next start`; the owner signs in (never type a password); 1440×900 + 375×812.
12. Classifier fixtures need LIVE wording from every family; dry-scan before trusting a change.
13. `$`-template heredocs trip the Bash check → use the file tool; the secret hook false-positives on an empty staged set.
14. Dev is tiny (≈ 240 events vs prod ≈ 60k): time every new RPC/read on PROD before release (editor `explain analyze`; the API's `statement_timeout` is 8 s). Unpacking jsonb payloads is the usual culprit → partial index with the test as predicate (0034: `record_counts` 25 s → 0.2 s).
15. Prod SQL editor: a destructive statement (even a `delete` inside a function body) opens "Potential issue detected" and the script does NOT run while a stale "Success" stays on screen → after each apply run `gate:migrations -- --prod`. Load files by hash-checked `monaco` `setValue` (paste and localhost fetch are blocked).

## Verification commands

```bash
npm test && npx tsc --noEmit && npx tsc -p tsconfig.check.json   # hermetic suite (parity 4/4) + both typechecks
rm -rf .next && npx next build && npx next start -p <fresh-port>  # no "start" script; `npm run dev` has the predev guard
# live gates: exit 0 / 1 / 2 + recipe; operator clients READ-ONLY unless --apply; args after `--`
set -a; . ./.env.local; set +a; export SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY
npm run gate:phase2b-isolation          # THE RLS proof; red = P0; re-run after any auth change
npm run gate:invite-flows               # also gate:phase2b-auth, gate:phase2b-watchlist, gate:gc-browse
BASE_URL=http://localhost:<port> npm run gate:2c1-authgate   # unauth blocked; also gate:2c2-rail … 2c4
BASE_URL=http://localhost:<port> npm run gate:history        # needs server + CRON_SECRET; DEV ONLY
npm run gate:plausibility -- --prod     # R1–R16, read-only; dev skips cron rules
npm run gate:edges [-- --prod]          # also gate:edges-schema, gate:calibration [-- --crosscheck], gate:scores
npm run gate:grants [-- --prod]         # roles hold exactly lib/verify-grants-checks.mjs EXPECTED
npm run gate:migrations [-- --prod]     # files vs ledger vs probes; --ledger-line <file> prints a new migration's lines
node scripts/ops/calibration-backfill.mjs [--from YYYY-MM --to YYYY-MM]   # DRY; --apply [--prod]
node scripts/ops/record-supersede.mjs --exclude kind:id --reason "…"     # DRY; --apply [--prod]
node scripts/dry/calibration-candidates-dry.mjs · deadline-allowlist-dry.mjs · time-cdf-dry.mjs   # read-only
# PROD_SUPABASE_ANON_KEY in .env.prod is the sb_publishable_… key
```

Full gate table (runs-where, live-API dependency, "if red, check first"): archived primer.

## Known debt / open threads

- ⚠ Calibration: Vercel memory peak not shown (universe avg 1.13 of 2.05 GB) → watch. Open: resolved legs of open events, named outcomes (C7). Low: `writeBins` "latest" uses the writer's clock; JS vs SQL rounding at an exact .5 in the 7th decimal.
- ⚠ Edge screener: ≈ 141/428 deadline boards stay `deadline_unverified` (list in the by-rule design note); fee asset unconfirmed until a real fill; `below_min_order` not replayable.
- ⚠ Signal record: anchorless events surface only in `verify-scores`; carried exclusions not re-derived; `verify-scores --prod` ≈ 51 s, near its 60 s budget (gamma pass 33 s).
- ⚠ Egress: crons ≈ 188 MiB/day measured on prod data after Phases 1–2 (from ≥ 2.02 GiB); not yet re-measured from Supabase's usage page after the deploy.
- ⚠ PR #43 (park deadline calibration) is open and conflicts with this file: its "D38" is taken here → rebase, renumber to D47, resolve `CONTEXT.md`.
- ⚠ Not verified on prod: signed-in pages (home, market view, watchlist, alerts, `/track-record` render) and the password-reset email flow; `snapshot` heartbeat.
- ⚠ UI: `/?m=<number>` deep-links go to `/watchlist`.
- ⚠ `nba-lebron-james-next-team` (prod browse): resolved market, OPEN latest snapshot (R7 AMBER) → dry-run → OK → apply (O8).
- ⚠ Backfill history swings up to 0.94/day (cron max 0.34): investigate before narration uses it.
- ⚠ Time-CDF: threshold-nested ladders unshaped; abbreviated/numeric/quarter dates `unparsed`; validator accepts out-of-range band indices (UI guards). PR #39.
- ⚠ Parked (unobserved live, D12): laso rung order; `TOUCH_RE .some()`; BUCKET_RE needs "between"; touch `boundLabel` hardcodes `$`; `nullif(lower(email),'')` hook hardening; GC v2 single-transaction delete.

## Archive

Pre-2026-12 notes: `notes/archive/workflows-2026-08/` (`primer.md` direction log + gate inventory, `decisions.md`,
`gotchas.md`, `_shared/`). Superseded docs: `notes/archive/` (June architecture design, v1 `API.md`,
`MARKET-TYPES-PLAN.md`, `AUDIT-2026-06-25.md`). Read the relevant entry before changing what a decision touches.
