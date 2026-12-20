# test/fixtures — frozen oracles (IMMUTABLE)

These files are the **pre-generalization reference** for the Phase 1 multi-market pivot
(`notes/archive/2026-06-architecture-design.md` §9). They were captured from the proven, committed v1 SpaceX output
**before any `core/` generalization** and must **never be edited** to make a test pass — a diff
against them is a real behavior change to investigate, not something to paper over.

- `spacex-reference-latest.json` — the full canonical SpaceX record (raw_inputs + derived + hash),
  copied verbatim from `docs/api/v1/latest.json` at freeze time.
  - frozen `raw_sha256`: **c1be52e4af45aa6e6d6be6e81c9bc6a96f4274990020fefa2f834449bab89003**
  - fetched_at: 2026-06-12T20:08:39.805Z · methodology 1.3.0 · schema 1.2.1 · assumptions 1.0.0
- `spacex-reference-history.json` — the 183-day full history (`docs/api/v1/history-full.json`),
  the oracle for the per-day re-derivation gate.

**The Phase 1 hard gate:** after generalization, the SpaceX config must reproduce the frozen
`raw_sha256` byte-identically AND every derived scalar must match `spacex-reference-latest.json`,
AND each frozen history day re-derived through generalized `core/` must match
`spacex-reference-history.json`. Verified at freeze time: current code reproduces the hash, the
record validates, and all 183 history days validate.

- `legacy/signal-log-store.legacy.mjs`, `legacy/record-store.legacy.mjs` — verbatim `lib/` modules from origin/main
  `6c30c47`, before the scan/score projections (audit BE P0-2/P0-3). Oracles for
  `test/scan-projection-equivalence.test.js` and `test/score-projection-equivalence.test.js`, which run old and new
  code over the same fake tables and require byte-identical writes / identical candidate selection.

## Frozen v1 archive copies (`v1-archive-*`)

Byte-identical copies of `docs/api/v1/{latest,methodology,history-full}.json` (and `history.csv`, added when the
v1 pipeline was deleted, CQ P1-7), taken when the live
record schema moved to `core/schema/record.schema.json` (audit CQ P0-2). `docs/api/v1/` is a frozen
archive that GitHub Pages keeps serving; no live code reads it (`test/v1-archive-not-imported.test.js`).
Tests read these copies instead. Never edit them.

## UI gallery fixtures (`gallery/`, PR 5.0)

Not oracles: view models for `/dev/gallery`. `gallery/market-records.json` is GENERATED from the captured live
fixtures above by `node scripts/dev/gallery-fixtures.mjs` (one record per detail-view shape; regenerate after a `core/`
change to a record's shape rather than editing it). `gallery/index.mjs` builds the other views' props (edges priced by
`core/edges/detect.js` on fixed books, the seeded record world, watchlist rows). `test/ui-gallery.test.js` renders them.
