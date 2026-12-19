# API — `/api/v1/`

A small, static, **public JSON API** for the SpaceX-IPO-market-cap signal. The files under
`docs/api/v1/` are served by GitHub Pages and *are* the product.

- **Base URL:** `https://ilanbenamaro-cyber.github.io/Prediction-Index/api/v1/`
- **CORS:** every file is served with `Access-Control-Allow-Origin: *` — fetchable from any origin.
- **Refresh cadence:** none. The market resolved and the files are a frozen archive; the pipeline that regenerated them was retired (2026-12). CDN `Cache-Control: max-age=600` (10 min).
- **Versioning:** breaking schema/formula changes ship under a new path (`/api/v2/`). Within v1, `methodology_version` (semver) signals computation changes; the JSON shape stays stable.
- **Scope:** public Polymarket data only.

## Endpoints

### `GET /api/v1/schema.json`
JSON Schema (draft 2020-12) for the canonical record. `core/validate.js` validates every
published `latest.json` against it at build (via `ajv`) and fails the build on any violation.

### Two output tiers (the firewall)
`derived` carries **Tier 1** market signal (pure price transforms), including
`derived.market.analytics` (shape, dispersion-over-time, velocity, calibration scaffold).
`derived.scenarios` is **Tier 2** — assumption-based (implied share price, round-over-round). Every
Tier-2 number carries an `assumptions[]` entry `{ name, value, unit, source, source_url, as_of,
confidence, range:[low,high], adjustable }`; with no usable input it is `status:"input_required"`.
The build fails if a scenario number lacks a sourced+dated assumption, or if an `assumptions` key
appears anywhere under `derived` outside `derived.scenarios`. Top-level `assumptions_version`
(registry `core/assumptions.json`) is embedded in every snapshot alongside `schema_version` and
`methodology_version`. SpaceX is private, so scenario inputs are dated, low-confidence press estimates.

### `GET /api/v1/latest.json`
The full canonical snapshot record — the single source of truth. Each "above $X" market is a
separate book, so raw midpoints are **arbitrage-adjusted** (volume-weighted isotonic regression)
into a monotone CDF before any metric is computed; `raw_prob` is preserved alongside `adjusted_prob`.

```jsonc
{
  "schema_version": "1.1.0",
  "methodology_version": "1.1.0",
  "asset": { "id": "spacex-ipo-market-cap", "platform": "polymarket",
             "market_url": "https://polymarket.com/event/…", "resolves": "2027-12-31" },
  "snapshot": {
    "snapshot_id": "2026-06-05T14:10:01.123Z",
    "fetched_at": "2026-06-05T14:10:01.123Z",
    "source": {
      "provider": "Polymarket",
      "endpoints": ["…/events?slug=…", "…/midpoints", "…/prices"],
      "raw_sha256": "1ebdf8d98876…"            // sha256 of canonical raw_inputs
    },
    "raw_inputs": [
      { "token_id": "2449…", "threshold": 2, "midpoint": "0.69", "best_bid": "0.68", "best_ask": "0.70", "volume": 764193.186 }
    ],
    "derived": {
      "implied_median": 2.13,                  // central (= adjusted CDF @ 0.50)
      "median": { "central": 2.13, "low": 2.12, "high": 2.13 },   // spread band (live; null if price-only)
      "implied_mean": 2.233,                   // central (base-case tails)
      "mean": { "central": 2.233, "low": 2.231, "high": 2.237 },  // tail-sensitivity range
      "iqr": { "p25": 1.93, "p75": 2.55 },
      "total_volume": 5523019.4,
      "adjustment": { "monotonicity_violations": 1, "max_adjustment": 0.0015 },
      "confidence": { "tier": "high", "score": 0.965, "reasons": ["…"] },
      "markets": [
        { "label": ">$2T", "threshold": 2, "raw_prob": 0.69, "adjusted_prob": 0.69,
          "prob": 0.69, "bucket_prob": 0.20, "volume": 764193.186, "volume_tier": "high" }
      ],
      "narrative": "The market values SpaceX's IPO-closing cap at a median $2.13T, …",
      "narrative_components": { "median_now": 2.13, "change_7d": { "abs": -0.22, "dir": "down" }, "…": "…" }
    }
  }
}
```

`prob` is a retained alias of `adjusted_prob` (keeps consumers working). `raw_prob` is the
pre-adjustment midpoint.

**Verify provenance (any record, not just latest):** SHA-256 of the canonical JSON of `raw_inputs`
— keys ordered `token_id, threshold, midpoint, best_bid, best_ask, volume`; array sorted ascending
by `threshold`; values exactly as stored — equals `snapshot.source.raw_sha256`. Works on
`latest.json` and on every archived `snapshots/YYYY-MM-DD.json`. The dashboard's *verify hash*
button does this in-browser via `crypto.subtle`; in Node:

```js
import { createHash } from 'node:crypto';
const ordered = rec.snapshot.raw_inputs
  .sort((a,b)=>a.threshold-b.threshold)
  .map(({token_id,threshold,midpoint,best_bid,best_ask,volume}) =>
    ({token_id,threshold,midpoint,best_bid,best_ask,volume}));
const h = createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
// h === rec.snapshot.source.raw_sha256
```

### `GET /api/v1/history.json`  *(lean — for charts)*
One small object per UTC day; this is what the dashboard loads for its trend chart.

```jsonc
[
  { "date": "2026-06-05", "implied_median": 2.19, "implied_mean": 2.273125,
    "iqr": { "p25": 1.927, "p75": 2.55 },
    "prob_1_8t": 0.855, "prob_2_0t": 0.69, "prob_2_4t": 0.355,
    "confidence": { "tier": "medium" } }
]
```

### `GET /api/v1/history-full.json`  *(heavy — per-day markets)*
Same days as `history.json` but each entry also carries the full `markets[]`
(`label, threshold, prob, volume, bucket_prob`) and the full `confidence` object. Used for
per-threshold day-over-day deltas and the movers panel. Larger; load only when you need
per-threshold history.

### `GET /api/v1/history.csv`
Flat CSV, one row per day. Columns: `date, implied_median, implied_mean, iqr_p25, iqr_p75,
confidence_tier,` then one column per threshold (`>$1T … >$4T`). Empty cells = that threshold
did not yet trade on that date.

```csv
date,implied_median,implied_mean,iqr_p25,iqr_p75,confidence_tier,>$1T,>$1.2T,…,>$4T
2025-12-12,1.1454545454545455,1.5804999999999998,,,low,0.58,0.47,…,
```

### `GET /api/v1/methodology.json`
Exact copy of [`core/methodology.json`](core/methodology.json): per-metric `method`, `robust`,
`assumptions`, `sensitivity_note`, and a `changelog`. See [METHODOLOGY.md](METHODOLOGY.md).

### `GET /api/v1/snapshots/YYYY-MM-DD.json`
Archived full canonical record for that day (same shape as `latest.json`, including
`raw_inputs`). The immutable audit trail.

## Notes
- All probabilities are `0.0–1.0`; valuations are in **$ trillions**.
- Confidence tiers: `high | medium | low` (see METHODOLOGY.md). Backfilled history is
  price-only → capped at `medium`.
- This API exposes **no** secondary-market / grey-market data.
