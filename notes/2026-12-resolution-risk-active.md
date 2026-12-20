# Resolution-risk flags (PR 6.4): gamma UMA survey and rule

Status: active. Closes the UMA part of the data-quant audit's "missing data" item (proposed outcome / dispute flag);
rule-ambiguity scoring by text is deferred (below).

## 1. Survey (2026-12-19, read-only gamma GETs)

Scope: every open event on `/events/keyset?closed=false&active=true` (the universe cron's own endpoint: 139 pages,
13,858 events, 219,757 markets inside them) plus the 600 most recently closed markets (`/markets?closed=true`, 20 a
page, newest `closedTime` first). "Tradable" = active, not closed, accepting orders (what the classifier and the
calibration candidates keep).

Fields that carry oracle state on a gamma market: `umaResolutionStatus`, `umaResolutionStatuses`, `umaEndDate`,
`umaBond`, `umaReward`, `customLiveness`, `resolutionMechanism`, `resolvedBy`, `automaticallyResolved`. No separate
"proposed outcome" or "liveness end" field is served on open markets (`umaEndDate` never appears on one).

| Field | Tradable markets (89,502) | Open event, not accepting orders (17,917) | Closed markets in open events (112,338) |
|---|---|---|---|
| `umaResolutionStatus` | absent 89,415 · `proposed` 40 · `disputed` 47 | absent (all) | `resolved` 102,760 · absent 9,578 |
| `umaResolutionStatuses` | JSON **string** always; `[]` 89,415, else a history such as `["proposed","disputed"]` (up to 30 entries) | `[]` (all) | `["proposed","proposed"]` 93,582, `["proposed"]` 9,056, `[]` 9,579, a few with `disputed` / `resolved` |
| `umaEndDate` | never | never | present exactly when `umaResolutionStatus` is `resolved` |
| `resolutionMechanism` | `oracle` 89,463 · `derived` 39 | `oracle` | `oracle` |
| `umaBond` | absent 53,269 · 500 / 250 most · up to 50,000 | 500 mostly | 250 mostly |
| `customLiveness` | absent 59,329 · `0` 28,639 · 900 / 1800 / 7200 / 600 | `0` mostly | absent / 900 / 0 |

Recently closed (600): 598 carry no UMA status at all (sports / auto-resolved), 2 `resolved`.

`resolutionStatus` (gotcha 4) is served by `/markets` but not on `/events/keyset` markets. A second pass over
`/markets` (600 closed by `closedTime`, 600 open by 24 h volume): closed `resolved` 597 / absent 3; open `active` 337 /
absent 263, while `umaResolutionStatus` on the same open sample read `disputed` 9, `proposed` 3. So `resolutionStatus`
carries no proposed/disputed state and is not used here.

Observations the rule relies on:

- On a tradable market the current status is absent, `proposed` or `disputed`; `resolved` appears only on closed
  markets. The current status equalled the last entry of the history on 87 of 87 flagged tradable markets (on closed
  markets the history need not end in `resolved`), so only `umaResolutionStatus` is read.
- Flagged tradable markets sit in 56 events. 24 of the 40 proposed and 16 of the 47 disputed are past their
  `endDate`; many proposals are on long-dated markets (for example a 2028 election leg at 1¢), i.e. early or
  contested proposals, so `proposed` alone is not settlement.
- Of the flagged markets, 15 legs are in classified structures (8 proposed, 7 disputed) on 2026-12-19.

Hermetic fixture of the live wording: `test/fixtures/resolution/gamma-uma-live.json` (eight tradable markets: three
proposed, three disputed, two unflagged; one closed `resolved`), fields reduced to what the rule reads.

## 2. Rule

- `core/edges/resolution.js resolutionOf(market)`: `'proposed' | 'disputed' | null` from `umaResolutionStatus` only,
  exact strings as served. Any other value (`resolved`, other casing, junk) reads as no flag (never an invented enum).
- **Edges** (D28): a leg carries `resolution` (omitted when not flagged); the edge carries `resolution` = the worst leg
  flag (disputed > proposed) and the rule marker `resolutionRule: 'uma_status_v1'` on every newly computed edge.
  A disputed leg makes the edge untradable with reason `resolution_disputed`. Order:
  `fee_unknown` > `past_end_date` > `resolution_disputed` > `deadline_unverified` > `below_min_order` > `net_not_positive`.
  Proposed is a neutral chip only. Edge schema 1.2.0 (additive).
- **Replay** (`lib/verify-edges-checks.mjs`, like 4.2's `feeModel`): rows with `resolutionRule` replay under the new
  order (a tradable row with a disputed leg fails; the edge-level flag must equal the worst leg flag); rows without it
  replay under the old order, and flags on such a row fail loudly. `verify-edges` notes the row counts per order.
- **Calibration**: a disputed market is never a candidate and never gets a signal; the universe lists the disputed ids
  of otherwise-eligible markets in `cal.disputed`, and the scan closes an open signal on one with reason
  `resolution_disputed` (after the usual close grace). A proposed market's signal carries `resolution: 'proposed'`
  (signal schema 1.4.0).
- **Record**: the display row (v2) keeps the logged flag; v1 rows are rebuilt at v1 by `verify-scores`.
- **UI**: `ResolutionChip` (a neutral `StateChip`, icon "!", explanation as its title) on legs (`LegList`), the edge
  page and drawer, cards and ALL rows, the signal drawer and calibration page, the market panel and table rows, and
  record rows. The home list reads flags with one small extra select per table (`… where payload->>resolution is not
  null`, a handful of rows), so the 0027 list views are unchanged and no migration is needed.

## 3. Universe and freshness

- Only `umaResolutionStatus` was added to the universe payload (poller `MARKET_KEYS` and `SLIM_KEYS`). It reaches a
  structure leg only when flagged, so the universe payload grows by at most a few hundred bytes.
- **Universe version change:** the shards are content-addressed, so the first universe run after deploy writes the
  shards that hold a flagged leg (15 legs today), and any later status change of a structured leg rewrites its one
  shard. Unflagged shards keep their version.
- Lag: the scan sees a status change at the next universe refresh (≤ 15 min, D30), plus the calibration close grace.

## 4. Prod impact (read-only, 2026-12-19, `node scripts/dry/resolution-risk-dry.mjs --prod`)

- `edges_current` (24–25 rows): 0 with a proposed leg, 0 with a disputed leg, so no tradable edge flips.
- `calibration_current` (139 signals): 0 on a proposed market; 1 tradable signal on a disputed market (a "Satoshi moves
  Bitcoin in 2026" leg whose history alternates proposed/disputed 30 times), which would close with reason
  `resolution_disputed`.

## 5. Deferred

- **Rule-ambiguity scoring by text** (ambiguous wording, external sources, past disputes on similar boards): later,
  reject-first, needs its own survey of live wording per family (gotcha 12).
- The dispute history (`umaResolutionStatuses`), bond size and liveness are not used: no rule yet needs them.
- Scoring finality already waits for a closed market with `umaResolutionStatus` or `resolutionStatus` = `resolved`
  (`core/record/score.js`); unchanged.
