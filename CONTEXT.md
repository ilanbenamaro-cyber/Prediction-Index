# CONTEXT — polymarket-tracker (Prediction Index)

A trader-edge product for Polymarket ("a Bloomberg for prediction markets", D27) built on a verified-data core:
every served number is isotonic-adjusted, firewall-checked, schema-validated and sha256-hashed by `core/` on the
backend, and it never shows a fabricated number. Home page = Opportunities: guaranteed contradiction edges and
statistical calibration signals, each linked to Polymarket and re-checkable in the browser.
It began as a single-market SpaceX IPO tracker (v1, validated with a hedge fund). Since 2026-06-17 it has
been a hosted multi-market product with accounts, watchlists, history, and five market shapes. GitHub repo:
`ilanbenamaro-cyber/Prediction-Index` (PUBLIC; the old polymarket-tracker URL redirects). Folder moved into
ai-workspace 2026-12-01; it is its own git repo, so run git as `git -C Projects/polymarket-tracker …`.

## Resume here (updated 2026-12-18)

- **Last done:** Phase 1 ("stop the bleeding") of the master enhancement plan (private `.private/2026-12-site-enhancement-plan-active.md`)
  is built, gated and merged into the LOCAL branch `enh/integration` (20 PR branches, 1625/1625 tests, tsc + build green);
  migrations 0023–0027 applied + verified on DEV only. Pushes, PRs, merges and prod SQL are refused by the executor's
  permission settings, so nothing reached prod: the ordered push queue + prod SQL list are in `.private/2026-12-owner-queue-active.md`.
- **Next step:** Phase 2 (`feat/scan-close-grace` …) branching from `enh/integration`; in parallel the owner pushes the
  queue in order (urgent: `fix/prices-history-v2`, `perf/scan-score-projections` — prod calibration and scoring are stalled).
- **Blockers:** owner: push/merge queue, prod migrations 0023→0027 (order in the queue), Supabase Pro before **2027-01-10**
  (O1; prod DB 296 MB), revoke the leaked token (O2), sign in again on localhost in the browser pane (UI checks).

## Stack & deploy

- **Edge screener (2026-12):** `/api/universe` (`*/15`, walks gamma → `core/edges/structure.js` → gzip-chunked universe in
  `scan_universe` + `scan_universe_chunks`) and `/api/scan` (`* * * * *`, books for structured tokens only → `core/edges/detect.js`
  → `edges_current` + append-only `edge_events` + insert-once `edge_anchors`). Ingest is behind `lib/ingest/` (poller now, a
  websocket worker later). Both routes return 503 on an aborted run.
- **Calibration (2026-12, on in prod since 2026-12-07 via `CALIBRATION_SCAN=on`; direction guard D34):** history → `calibration_samples` + ledger
  `calibration_markets` → SQL RPC `calibration_aggregates()` → versioned `calibration_bins`. Operator backfill
  `scripts/ops/calibration-backfill.mjs` (dry by default, resumable); daily `/api/calibration-refresh` (`30 3 * * *`,
  503 `no_watermark` until a full backfill wrote one). With the flag on, `/api/universe` stores candidates + live bins
  as `cal` in the universe and `/api/scan` confirms them with real books AFTER the edge write, in its own try
  (`calibration_current` / append-only `calibration_events` / insert-once `calibration_anchors`, same writer as edges:
  `lib/signal-log-store.mjs`). Design `notes/2026-12-calibration-design-active.md`; plan + run log
  `notes/2026-12-calibration-phase2-plan-active.md`.
- **Signal record (phase 3, D35):** `/api/score` (`0 * * * *`, `lib/score-run.mjs`, scoring pure in `core/record/`) scores
  every logged edge/calibration signal once all its legs settle, into insert-once `signal_scores` (corrections = new rows
  via `supersedes`; `scripts/ops/record-supersede.mjs`, dry by default); `/track-record` reads it (`lib/record-format.mjs`).
- **Time-CDF (D37, branch feat/time-cdf):** `core/timing/legs.js` (leg dates, ET end of day) → `proof.js` (largest group
  verified by `deadlinePairVerified` both ways; sticky proof stored in `derived.timing.basis`, re-proved from the prior
  record; rolling ladders re-prove from the live batch) → `curve.js` (reverse PAVA, windows, median/band window indices,
  order breaks > 0.5 pp) → `core/deadline-cdf.js` record (schema 2.2.0, methodology 1.15.0). Routed FIRST by
  `marketShapeFromEvent` (core/fetch.js); page `components/zones/DeadlineCdfDetailView.tsx`; history headline = adjusted
  chance by the last curve leg, series cut when the leg changes. Dry run: `node scripts/dry/time-cdf-dry.mjs`.
- **UI (D31):** `/` Opportunities (`lib/opportunities-format.mjs` pure, `lib/opportunities-read.mjs`,
  `components/opportunities/`), `/markets?m=<event slug>`, `/watchlist?m=`, `/how-it-works`, `/edge/[id]`,
  `/calibration/[marketId]`; `/screener*` and `/?m=` redirect. State lives in the URL (`?open=e:|c:<id>` drawer).
  Design `notes/2026-12-ui-overhaul-design-active.md`.
- **App:** Next.js (App Router) + TypeScript on **Vercel** (Pro). `vercel.json` crons: `/api/snapshot` 02:00 + 18:00,
  `/api/universe` `*/15`, `/api/scan` every minute, `/api/calibration-refresh` 03:30 UTC. Measured 2026-12-06 (12 h):
  universe P95 59 s / avg 1.11 GB of 2.05 GB, scan P95 16 s / avg 825 MB. Polymarket gamma (metadata) and CLOB (prices) are the only data
  sources. There is no secondary-market data.
- **DB/auth:** **Supabase**. Dev project ref `dxoyxjxcfbgygvjvrrfk`; prod ref `pcmdavmstcwxjpmpmhce`.
  `.env.local` points to dev. `.env.prod` (gitignored) is read only by operator scripts' `--prod` flag, and
  `scripts/operator-env.mjs` prints the target ref and refuses mismatches. Migrations `supabase/migrations/0001…0027`
  (+ `_down`) are applied by hand in the SQL editor: 0001–0022 on dev AND prod; 0023–0027 on dev only (2026-12-18).
  Ledger 0031 `schema_migrations`; every later migration ENDS with its ledger insert (`verify-migrations --ledger-line`).
- **CI:** `.github/workflows/ci.yml`, the `hermetic-tests` job, is a REQUIRED check on `main`: `npm audit --omit=dev
  --audit-level=high`, `node --test`, `tsc --noEmit`, `tsc -p tsconfig.check.json` (checkJs, loose), eslint on changed
  files + prettier on added files (no repo-wide reformat), `next build` with dummy public env; zero secrets. Actions
  pinned by SHA; `.github/dependabot.yml` (npm weekly, actions monthly). Live `scripts/gates/verify-*` gates stay operator-run.
- **Legacy v1:** GitHub Pages serves `docs/` (`index.html`, `note.html`, `docs/api/v1/*`): the frozen resolved SpaceX
  record, kept as static files (the public provenance anchor). The v1 pipeline (`update.yml`, root `*.js`, `renderers/`,
  SQLite/email deps) was deleted in 2026-12 (CQ P1-7); tests read byte-identical copies in `test/fixtures/v1-archive-*`.
  pm2 was decommissioned; never re-add it. A stopped, stale `polymarket-tracker` pm2 entry still points at the old
  `~/Polymarket-tracker` path (owner to remove: `pm2 delete polymarket-tracker && pm2 save`).
- **Code map:** `core/` holds formulas and pipeline (pure). `lib/` holds server I/O, cache, history and compute
  orchestration. `app/` + `components/` hold the UI (`zones/` market detail + watchlist, `opportunities/`, `shell/`). `scripts/`:
  `gates/` (verify gates, `npm run gate:<name>`), `ops/` (operator tools), `dry/` (read-only dry runs), `dev/` (dev-only
  seeds, predev guard, test hooks); `scripts/operator-env.mjs` is the shared target/client factory. `test/` holds the hermetic suite.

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
| D23 | *(superseded by D31)* **LEDGER design:** split signal bar, colour = meaning, 0 radius, IBM Plex Mono for data. | Institutional-terminal language. |
| D24 | **Detail history reads use `readHistoryLean`.** `readHistory` keeps full records for the provenance re-hash. | Fetch only what's displayed. |
| D25 | **Merges go through PRs with CI green, via `gh pr merge N --merge`.** The operator's GitHub UI clicks failed to land 3× (PR #16's landed, 2026-12-01); always verify with `gh pr view N --json state,mergeCommit`. | `main` is protected; phantom merges happened. |
| D26 | **Plausibility monitor = a read-only gate, rules R1–R15 (approved 2026-12-01) + R16 calibration-refresh heartbeat (30 h, PR 1.6).** Pipeline + cron-clock rules (R1–R6, R16) are prod-only (dev has no cron); ledger and jump rules look back 72h only; browse records are INFO-only, because serve-time recompute protects them; RED = exit 1. Thresholds come from one survey of 7 watched markets, so re-survey before tuning. | The September outage (2026-09-04→09-14) went unseen; a ledger nobody reads is not a monitor. |
| D27 | **Edge Screener = trader-edge product (owner, 2026-12-01).** Retail first, desks later; edges = structural contradictions (guaranteed, phase 1) + calibration (statistical, phase 2) + signal record (phase 3). Screener on its own route; home page unchanged. | Owner rescope: "best data → profitable traders". |
| D28 | **"Tradable" means locked-in at executable asks.** Every bought leg needs a real ask with depth (witness); fees from gamma `feeSchedule` (`rate·p·(1−p)`, unknown → untradable); reasons `fee_unknown` > `past_end_date` > `deadline_unverified` > `below_min_order` > `net_not_positive`; stale (>3 min) never tradable. Deadline pairs are tradable only via the allow-list (2026-12-07, `notes/2026-12-deadline-allowlist-design-review.md`): the rules' single "resolve to Yes if" sentence defines an explicit window from market creation to the leg's own date, no persistence/as-of/on-a-date/negated/aggregate words, no external rules, no above/below in questions, and both legs created within 10 min of each other (gamma createdAt/startDate); bare "by <date>" rules verify only via the D36 `by` form. | One wrong "guaranteed" trade costs a trader real money. |
| D29 | **Classifier is text-only and reject-first.** Threshold needs survival shape + explicit same-direction wording agreeing with the parser + one `$` token + identical endDate/template; touch, negation, cross, persistence/window words, spaced suffixes, mixed date granularity → null. Exclusive = `negRisk` only, NO side only. | A live scan showed 1,750 bogus edges from touch boards; 5 review rounds closed the wording holes. |
| D31 | **UI = D31 look and flow (owner, 2026-12-07, from mockups):** Opportunities is home; nav Opportunities · Markets · Watchlist · How it works (bottom bar on phones); Inter (self-hosted) + IBM Plex Mono, rounded cards; green = guaranteed, amber = statistical, red = negative/stale. Headline = best SINGLE tradable guaranteed edge ≥ $1 (never a total); guaranteed and statistical never mixed or summed; rows < $1 hidden by default, sorted by net $; a stale/untradable item never gets a green Trade button. | Owner disliked look/feel/flow; legs are shared so totals mislead; trust rules must survive a redesign. |
| D32 | **Calibration = strict and dark-launched (owner, 2026-12-01/06; design C1–C7):** Yes/No only (named outcomes excluded for now though 32% of ≥ $10k markets), resolved ≥ 2023-01-01, volume ≥ $10k; horizons by days to `endDate` with no look-ahead; min n 200 per half, live only if the bias repeats after the 2025-07-01 split; signal only if the Wilson bound beats ask + fee, ≥ 24 h to end, ≥ $10k traded. Owner knobs live in `core/calibration/config.json` and are hashed into the bins version; `methodology.json` deliberately NOT bumped (it stamps every market record). | Statistical edges must not look guaranteed; ~216 bins at 95% throw ~12 false biases by chance. |
| D33 | **Deadline allow-list (owner, 2026-12-07; design `notes/2026-12-deadline-allowlist-design-review.md`; tightened by D36: No-override check).** A deadline pair is verified only if every leg's single `resolve to "Yes" if` sentence defines a window **from market creation** to the leg's own date, its paragraph has no persistence / as-of / `on <date>` / negated / universal / aggregate words, the rules don't defer to external text, no question says above/below, AND both legs were created within 10 min (gamma `createdAt`/`startDate`, symmetric). Otherwise `deadline_unverified`. Edges carry `deadlineVerified`; `verify-edges` re-runs the pair check on the stored universe (it holds no rules text). | Questions can't show nesting; rules can. Windows start at each leg's creation, so legs created apart can both lose; a final review found 5 false-allow classes, all closed. |
| D34 | **Calibration direction guard (owner, 2026-12-07; design C8):** YES only in an `over` bin, NO only in an `under` bin, no direction → neither; enforced in `detectCalibration`, the `findCandidates` prefilter and `verify-calibration`'s `checkSignal` (PR #24). | The full-history candidate pass had 2 of 2 signals opposite their bin (asks above the bin's bound inside a wide band, not the bin's bias). |
| D35 | **Signal record (owner, 2026-12-07; design O1–O8):** counted = tradable at open and ≥ $1; scored at the FIRST logged counted moment (else the anchor, shown as "not counted"), never a later better price; stored write-once; a leg is final when closed and UMA or the oracle (`resolutionStatus`) says resolved with a clean 1/0, else void; no dollar totals; buggy signals stay visible as excluded rows; page behind login. Ledger rulings R1–R14 in the plan. | A track record is only trusted if it can't be cherry-picked or rewritten. |
| D36 | **Deadline "by" rule (owner, 2026-12-08; design `notes/2026-12-deadline-by-rule-design-review.md`, approach A).** A deadline leg also verifies in the `by` form (allow-listed event verb; state/start/comparison/copula/persistence words rejected; `on <date>` and persistence-to-a-date rejected elsewhere); for both forms any "No" override other than the exact default line, any 50-50/invalid/void/refund outcome (R-A token arm) and `on|at the close/end/start of <date>` (R-B) reject. Details and the live counts are in the design note. | Most "by <date>" rules prove nesting from the text; a false allow costs more than a gated board, so doubt rejects. |
| D37 | **Time-CDF phase 1 (owner, 2026-12-17; design `notes/2026-12-time-cdf-design-active.md`, coverage option B).** A deadline ladder gets a timing curve only when nesting is PROVEN from text before any price: the largest group of legs whose every pair passes `deadlinePairVerified` both ways (≥ 2), sticky in the record and re-checked each compute (an edited live leg clears loudly; creation checks fail closed). Leg date = question date 11:59 PM ET (month → last day, year → Dec 31, "before X" → day before; endDate > 2 days off → excluded, logged). No interpolation/extrapolation; "after last date or never" is one lump; order break = raw later < earlier by > 0.5 pp, shown and linked, never hidden; neutral colours only. | A curve on unproven nesting fabricates a distribution (the 5.6 lesson); traders need the timing read the raw view can't give. |
| D38 | **Enhancement process + security rulings (2026-12-18, plan R6/R11/R14):** `/api/market` needs a session or the cron bearer (401 otherwise); middleware exemptions exact-match; security headers in `next.config.mjs`; ≥ 500 bodies are `{error:'internal', ref}` and pages render `ErrorState` with a ref (grep-guarded, never raw error text); client roles hold exactly the privileges in `lib/verify-grants-checks.mjs` (0025, `verify-grants`); internal docs live in `notes/` (Pages serves only the legacy site + `api/v1`); `next` pinned 15.5.31 + postcss override. Pushes/prod SQL refused for the executor → local `enh/integration` + owner push queue. | Public repo + Pages; every unknown privilege or raw error is an exposure. |
| D39 | **Numbers the data can't support are withheld (2026-12-18, plan 1.8–1.10, R8):** survival needs one `$` token per leg, one template, strictly distinct thresholds, no conjunction (else categorical-by-date or 422); dollar ladders parse K/M/B/T; **no mean when > 20% of the mass sits in an open tail** (generic ladders; reliability LOW `tail_mass_unbounded`); bucket mass outside [0.8, 1.25] → raw only, "not X" legs → conditional (< 5% suppressed); a lone bid/ask is a bound, not a midpoint (no weight, reliability ≤ MEDIUM). Methodology 1.17–1.19, schema 2.4.0; SpaceX parity untouched. | The tail mean is an extrapolation assumption (D1 keeps those out of Tier 1); 88/188 live survival boards had one. |
| D40 | **Calibration inputs and freshness (2026-12-18, plan 1.6/1.11):** price history comes from data-api `/v2/prices-history` (CLOB's was retired, HTTP 410) at 12 h buckets keeping only 00:00 UTC points (reproduces the old series: 8,743/8,743 samples exact); bins > 48 h old suppress signals (`bins_stale`), > 30 h make `verify-calibration`/R16 RED; a signal must be within `maxGapFromBinMean` 1¢ of its bin's mean price (stopgap until 4.1). | A stale or far-from-mean bin rates the wrong price; stale bins must block, not badge. |
| D41 | **Record + ops reads (2026-12-18, plan R10/R5, 1.3/1.7/1.15):** `/track-record` reads `signal_scores` + insert-once `signal_score_display` (0024) only, never the event logs; scan/score reads are light projections (keyset, payloads only for chosen seqs); every cron takes a lease row (0026, `skipped_locked`) and writes `cron_heartbeat`; public `/api/health` (ages only) + `health.yml` opens one issue per red job; freshness cadence is a per-pipeline input (v1 Actions for SpaceX, Vercel crons for hosted). | Unbounded reads stalled scoring and the gate; an alert channel nobody has to remember to run. |
| D30 | **Two-speed scan with compact chunked universe (owner, after spike).** Universe ≤45 min old or the scan refuses; universe stored gzip+chunks+pointer, cached in memory by version. Edge tables deny-all RLS, service-role only; `edge_events`/`edge_anchors` append-only by REVOKE (0019); anchor = earliest `opened` event; resize baseline = last logged state. | Full scan doesn't fit a minute (≈115 s); one 39 MB row write failed (520). |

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

1. A new table does NOT reliably grant `service_role` (prod 42501 on `cron_runs`): put explicit grants (table + sequence) IN the migration and verify-after-apply on dev AND prod. A write probe on an append-only table is PERMANENT (a dev `__probe__` event had to be deleted by hand): probe deletes against a row that does not exist.
2. `REVOKE … FROM PUBLIC` strips `authenticated`'s implicit EXECUTE, and Supabase also grants anon/authenticated directly: revoke from `public, anon, authenticated`. Dev and prod default privileges differ, so dev passing proves nothing.
3. CLOB fabricates: `/midpoint` returns 0.5 over an empty book; `/last-trade-price` returns `{"price":"0.5","side":""}` for bookless tokens. The side and the book are the tells, never the price. `/books` asks arrive DESCENDING (best ask = last), as strings; 37% of books are empty; batch ≤ 500 tokens.
4. Gamma: `outcomePrices` on an OPEN leg mirrors live prices; `endDate` is NOT resolution time (markets close early) and can be stale or tied; a leg with no `clobTokenIds` must be dropped. Some closed-events keyset pages 500 at `limit=100` every time but work at 20 → `walkResolvedMarkets` shrinks that page. `/markets?id=` returns closed markets ONLY with `closed=true` (absent = not closed); ~74% settle via the oracle (`resolutionStatus:'resolved'`, `umaResolutionStatus` null). Keyset pages with `limit` > 50 answer `{"error":"gzip_required"}` without `Accept-Encoding: gzip` (Node `fetch` sends it; curl/Python tooling must).
5. Two `next dev` on one `.next` wedges every route (recover: `pkill -f "next dev"; pkill -f next-server; rm -rf .next; npm run dev`). Caching masquerades as a logic bug (stale `.next`, browser cache, `x-vercel-cache: HIT`, and the 15-min Supabase record cache: right after a deploy a market viewed in the last 15 min still serves the OLD build's record → check one not viewed recently): suspect caches first. Sibling sessions switch this checkout's branch → work in `git worktree add .worktrees/<name>` (in `.git/info/exclude`; symlink `node_modules`, copy `.env.local`); `preview_start` reads only the workspace-root `launch.json`, so API-only checks there use a background `npx next start -p <port>`.
6. A breaking `derived` reshape has THREE surfaces (code/fixtures, committed `docs/api/v1/`, stored DB records, above all RESOLVED rows no cron recomputes). Synthesized records never invent an enum value; `Number(null) === 0`; protect the frozen record by its event slug.
7. Postgres/PostgREST write traps: `ignoreDuplicates` upserts silently no-op (re-read to confirm); a view's `select *` is frozen at create time (`CREATE OR REPLACE VIEW` + `notify pgrst`), views need `security_invoker = on`.
8. Bearer-authed routes must be exempt from the session middleware (`lib/cron-route-status.mjs`, exact match) or they redirect to /login with a 200: snapshot, backfill, scan, universe, calibration-refresh, score.
9. Gates: `verify-history` runs a REAL snapshot (dev only); `verify-plausibility` exits 1 on dev by design; `verify-edges(-schema)` and `verify-calibration` are read-only on prod. Dev has no cron, so dev pages go stale within minutes: run `/api/universe` then `/api/scan` on a local `next start` with `CRON_SECRET` first. The session's permission classifier can block `--prod --apply` even with a standing OK → ask the owner to allow it.
10. Price history: CLOB `/prices-history` is RETIRED (410 since ~2026-12-10) → data-api `/v2/prices-history`, only via `lib/ingest/price-history-v2.mjs`: 12 h buckets (`bucket_seconds=43200`, permanent depth), keep ONLY rows stamped at 00:00 UTC = the old one-point-per-date series. Its 1-day buckets are NOT equivalent (a market opening before 12:00 gets a "00:00" point priced at 12:00); terminal ticks (`resolution_seconds` 0) have width-dependent timestamps. Unknown token = 200 + empty; send a User-Agent.
11. UI checks: use the built-in browser on a local `next start` (fresh port; the localhost login cookie survives port changes; the owner signs in themselves). Never sign in with a password yourself. Emulate 1440×900 and 375×812, reset to desktop after. Vercel env-var redeploys ask for the owner's 2FA code → hand the dialog to them.
12. Classifier fixtures must use LIVE wording from every observed market family (touch, buckets, negation…): a green suite shipped 1,750 bogus edges until a live dry scan exposed them. Dry-scan before trusting any classifier change.
13. PostgREST caps reads at 1,000 rows (page with a stable order + `count:'exact'` cross-check), and a multi-MB jsonb write returns a Cloudflare 520: chunk big payloads. A `.mjs` module is typed only by a sibling `.d.mts`.
14. `next/font/google` + Inter can fail on Vercel only (Google sometimes serves extension-less `/l/font?kit=` URLs → "Cannot read properties of null (reading '1')") → Inter is self-hosted (`@fontsource-variable/inter`); check the Vercel preview, not just a local build.
15. Shell heredocs containing `$`-templates (JSX/JS) can trip the Bash safety check → write the script with the file tool and run it; the pre-commit secret hook false-positives on an EMPTY staged set (e.g. `git commit --amend` with nothing staged) → don't amend just to reword.

## Verification commands

```bash
npm test && npx tsc --noEmit  # node --test, hermetic (1625 on enh/integration; +PR 2.5/2.6 tests), parity 4/4; tsc 0 errors
npx tsc -p tsconfig.check.json   # checkJs over core lib scripts app components: 0 errors (CI step)
rm -rf .next && npx next build && npx next start -p <fresh-port>   # no "start" script; `npm run dev` predev guard (DEV_GUARD=off)
# live gates (exit 0 pass / 1 fail / 2 not-run + recipe; operator-env clients READ-ONLY unless --apply), dev env loaded;
# each gate is also `npm run gate:<name> -- <args>` (name = file minus verify-, e.g. gate:edges -- --prod):
set -a; . <(sed 's/^export //' .env.local); set +a; export SUPABASE_ANON_KEY="$NEXT_PUBLIC_SUPABASE_ANON_KEY"
node scripts/gates/verify-phase2b-isolation.mjs   # THE RLS regression proof; red = P0, re-run after any auth change
node scripts/gates/verify-invite-flows.mjs        # 45 checks; also verify-phase2b-auth / -watchlist, verify-2c*, verify-gc-browse
BASE_URL=http://localhost:<port> node scripts/gates/verify-history.mjs   # needs server + CRON_SECRET; DEV ONLY
node scripts/gates/verify-plausibility.mjs --prod   # monitor R1–R16, READ-ONLY; dev skips R1–R6, R16 (no cron there)
node scripts/gates/verify-edges.mjs [--prod]         # edge screener: universe fresh+decodes, every edge re-hashed+replayed, anchors
node scripts/gates/verify-edges-schema.mjs [--prod]  # edge tables/RLS/0019 append-only; prod = strictly read-only
node scripts/gates/verify-calibration.mjs [--prod] [--crosscheck]  # bins/aggregates/samples/signals/anchors; READ-ONLY
node scripts/ops/calibration-backfill.mjs [--from YYYY-MM --to YYYY-MM]   # DRY (no DB); --apply [--from-file f] [--prod]
node scripts/dry/calibration-candidates-dry.mjs [--prod | --bins-file f]  # what the list would show; read-only
node scripts/gates/verify-scores.mjs [--prod]        # signal record: counts, every score re-hashed+replayed vs gamma, unscored > 24 h; READ-ONLY
node scripts/gates/verify-grants.mjs [--prod]        # anon/authenticated hold exactly lib/verify-grants-checks.mjs EXPECTED (0025); READ-ONLY
node scripts/gates/verify-migrations.mjs [--prod]    # files vs schema_migrations ledger (0031) vs one probe each; READ-ONLY; --ledger-line f
node scripts/ops/record-supersede.mjs --exclude kind:id --reason "…" [--prod] [--apply]   # or --correct; DRY by default
node scripts/dry/deadline-allowlist-dry.mjs [--json f]   # live deadline boards/pairs verified + edges; no env, no DB
# PROD_SUPABASE_ANON_KEY in .env.prod is the sb_publishable_… key
```

The full gate table (runs-where, live-API dependency, "if red, check first") is in the archived primer.

## Known debt / open threads

- ⚠ Calibration (live since 2026-12-07; 10 signals, 2 live bins at the 2026-12-08 re-read): Vercel memory PEAK not shown
  (universe avg 1.13 GB of 2.05 GB, +15% vs baseline; scan 0.2% / universe 1% platform timeouts) → watch. Open: the resolved-legs-of-open-events walk, named outcomes (C7). Low: `writeBins` "latest" uses the writer's clock; JS vs SQL rounding at an exact .5 in the 7th decimal could differ.
- ⚠ Edge screener phase-1 debt: 141 of 428 live deadline boards stay `deadline_unverified` (D36 + R-A/R-B): R-A outcome-token rejects (12, incl. benign "invalidation"/"cancel" qualifiers; conditional overrides without a token, e.g. "remain open until … third calendar date", are NOT rejected), two-Yes-path, condition-first, state verbs, 5 "no"-word false-positive rejects, IPO "acquired → immediately No", "on or before"; a second Yes path worded "resolves to" / condition-first isn't counted by the one-primary-sentence rule (4 by + 23 window boards carry such sentences; read ones are benign qualifiers); fee formula not confirmed by a real fill; `below_min_order` not replayable from hashed books (min_order_size unhashed); overlapping scans can duplicate `opened` events; abbreviated months not parsed in questions (parseByDeadline); R-B misses bare years ("at the end of 2026"), day-first ("31 December 2026") and yearless dates; a whole-description point-in-time check for the window form was not adopted (≈39 live boards); edges recorded before 2026-12-06 have no slugs (no Polymarket links).
- ⚠ Signal record: a signal with events but no anchor row is reported only by `verify-scores`; carried exclusions for old rows aren't re-derived (R12); the qualified basis exists only for flips logged after deploy; returns show "-" where P&L shows "−". `verify-scores --prod` is near its 60 s / 15 MiB budget (gamma 7–30 s).
- ⚠ Enhancement Phase 1 open (2026-12-18): crons ≈ 1.18 GiB/day plain on prod data with the new code (target 0.9; the calibration carried-row re-read 351 MiB/day goes with PR 2.2's `log_scan` RPC, universe chunks 353 MiB/day with 2.3); every prod after-deploy check is pending the push queue.
- ⚠ UI: the Details drawer doesn't move keyboard focus (5.3); deep-links to watchlist ids
  `/?m=<number>` go to `/watchlist` (slug ids to `/markets`).
- ⚠ `nba-lebron-james-next-team` (prod, browse): `markets` = resolved but latest snapshot is OPEN (R7 AMBER).
  Remediate with dry-run → owner OK → apply.
- ⚠ Backfill `prices-history` swings: daily |Δ| up to 0.94 (cron max 0.34), e.g. the Senate board flipping
  0.5 ↔ 1.0 in May 2026. Investigate before pre-watch history feeds narration.
- ⚠ Prod `cron_runs` #72 (2026-09-08 18:00) is a stale `status='started'` orphan from the September outage (history only).
- ⚠ Time-CDF (D37) debt: threshold-nested ladders ("1450+/1470+") have no shape; abbreviated-month/numeric/quarter leg dates `unparsed`; backfill still uses the old router (rows cut by the reader); boards resolved before first compute stay categorical; validator accepts out-of-range median/band indices (UI guards). Full list: PR #39.
- ⚠ The INC 8 live proof (backfill fan-out through the new configured base) awaits its next natural subject.
- ⚠ Parked: laso unit-collision rung order; `TOUCH_RE` `.some()`; BUCKET_RE requires the literal "between";
  touch `boundLabel` hardcodes `$`; `nullif(lower(email),'')` hook hardening at the next auth migration;
  methodology.json publish drift-check; hermetic fixture for verify-phase2-binary; GC v2 single-transaction delete.

## Archive

Pre-2026-12 notes: `notes/archive/workflows-2026-08/` (`primer.md` DIRECTION log + GATE INVENTORY, `decisions.md`, `gotchas.md`,
`_shared/`). Read the relevant entry before changing anything a decision above touches; where sources conflict, the newest wins.
