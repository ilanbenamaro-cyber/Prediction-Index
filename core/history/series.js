// core/history/series.js — PURE chart series from history rows (PR 3.6: split from core/history/derive.js to keep
// each file under 600 lines; moved verbatim). Lean {date,value}[] per line; the heavy record JSONB never ships.

import { ordered, ladderProbAt, latestModeSegment, headlineMode } from './derive.js';

/** The representative thresholds for the multi-line chart: the rungs nearest P=0.75 / 0.5 / 0.25
 *  in the latest snapshot — they bracket the distribution (low / at-the-money / high tail) without
 *  the 0%/100% noise rungs. Deduped, ordered high→low threshold (v1's three-line hierarchy). */
function pickChartThresholds(markets) {
  if (!Array.isArray(markets) || markets.length === 0) return [];
  const chosen = [];
  for (const target of [0.75, 0.5, 0.25]) {
    const m = markets.reduce((best, x) => (x.prob != null && Math.abs(x.prob - target) < Math.abs((best?.prob ?? Infinity) - target) ? x : best), null);
    if (m && !chosen.includes(m.threshold)) chosen.push(m.threshold);
  }
  return chosen.sort((a, b) => b - a);
}

/**
 * v1 ITEM 7: the multi-line dual-axis chart series for a SURVIVAL/BUCKET ladder — per-threshold
 * P(>X) lines on the probability axis (0–100%) plus the implied median (+ faint mean) on the value
 * axis, exactly the v1 trend chart. Returns null for binary/touch/categorical (single-line: the
 * caller falls back to the lean headline series) and below 2 points. Lean {date,value}[] per line —
 * the heavy record JSONB is read here on the server and never shipped; only the scalars cross.
 * `lowDays` carries the dates whose confidence was 'low' so the client can dash those segments.
 */
export function deriveChartSeries(history) {
  const rows = ordered(history);
  if (rows.length < 2) return null;
  const kind = rows[rows.length - 1].kind;
  const isLadder = kind === 'threshold_ladder' || headlineMode(kind) === 'median'; // survival | bucket_pmf | legacy
  if (!isLadder) return null;
  const latestMarkets = rows[rows.length - 1].record?.snapshot?.derived?.markets ?? [];
  const thresholds = pickChartThresholds(latestMarkets);
  const probLines = thresholds
    .map((t) => ({
      key: `p-${t}`,
      threshold: t,
      points: rows.map((r) => ({ date: r.snapshot_date, value: ladderProbAt(r.record, t) })).filter((p) => p.value != null),
    }))
    .filter((l) => l.points.length >= 1);
  const medianPts = rows.map((r) => ({ date: r.snapshot_date, value: r.implied_median ?? null })).filter((p) => p.value != null);
  const meanPts = rows.map((r) => ({ date: r.snapshot_date, value: r.implied_mean ?? null })).filter((p) => p.value != null);
  const valueLines = [];
  if (medianPts.length >= 1) valueLines.push({ key: 'median', label: 'Implied median', points: medianPts });
  if (meanPts.length >= 1) valueLines.push({ key: 'mean', label: 'Implied mean', points: meanPts, faint: true, dashed: true });
  if (probLines.length === 0 && valueLines.length === 0) return null;
  const lowDays = rows.filter((r) => r.confidence_tier === 'low').map((r) => r.snapshot_date);
  // P25–P75 IQR band behind the median (multi-series pass, 2026-07-06): the dispersion of the
  // settlement distribution over time, read off the value axis. Only from an OBJECT iqr (p25+p75);
  // a legacy numeric iqr is width-only → no band. Requires ≥2 days like every plotted series.
  const band = [];
  for (const r of rows) {
    const iqr = r.record?.snapshot?.derived?.iqr;
    if (iqr != null && typeof iqr === 'object' && iqr.p25 != null && iqr.p75 != null) {
      band.push({ date: r.snapshot_date, lo: iqr.p25, hi: iqr.p75 });
    }
  }
  return { dual: true, probLines, valueLines, lowDays, band: band.length >= 2 ? band : null };
}

/**
 * The per-outcome chart series for a CATEGORICAL market (multi-series pass, 2026-07-06): the top
 * 4 outcomes by CURRENT de-vigged probability, each tracked by LABEL across days (a day missing
 * that outcome skips the point — never fabricated). One % axis; the legend names each outcome.
 * Lean {date,value}[] only. Returns null for non-categorical rows, <2 days, or no outcomes.
 * @param {Array<object>} history readHistoryLean rows (shape 'categorical')
 * @returns {{ dual: false, probLines: Array<{key: string, label: string, points: Array<{date: string, value: number}>}>, valueLines: [], lowDays: string[] } | null}
 */
export function deriveCategoricalSeries(history) {
  const rows = latestModeSegment(ordered(history)); // 5.6: one mode per chart — no spliced semantics
  if (rows.length < 2) return null;
  if (rows[rows.length - 1].kind !== 'categorical') return null;
  // Guarded rows (5.6) carry raw_probability with `probability` suppressed — the chart plots
  // whichever the segment's mode provides (the segment is mode-homogeneous by construction).
  const val = (o) => o?.probability ?? o?.raw_probability ?? null;
  const latest = rows[rows.length - 1].record?.snapshot?.derived?.outcomes ?? [];
  const top = latest
    .filter((o) => o?.label && val(o) != null)
    .sort((a, b) => val(b) - val(a))
    .slice(0, 4);
  if (top.length === 0) return null;
  const probLines = top
    .map((o) => ({
      key: `o-${o.label}`,
      label: o.label,
      points: rows
        .map((r) => {
          const hit = (r.record?.snapshot?.derived?.outcomes ?? []).find((x) => x?.label === o.label);
          return hit && val(hit) != null ? { date: r.snapshot_date, value: val(hit) } : null;
        })
        .filter(Boolean),
    }))
    .filter((l) => l.points.length >= 1);
  if (probLines.length === 0) return null;
  const lowDays = rows.filter((r) => r.confidence_tier === 'low').map((r) => r.snapshot_date);
  return { dual: false, probLines, valueLines: [], lowDays };
}

/** The representative barrier level of a touch side: the level whose CURRENT P(touch) is nearest
 *  50% — the informative strike (deep-ITM ~1 and deep-OTM ~0 levels carry no trend signal). The
 *  same "bracket the action" idea as pickChartThresholds. null on an empty/missing side. */
function pickTouchLevel(series) {
  if (!Array.isArray(series) || series.length === 0) return null;
  const best = series.reduce((acc, p) => (p?.prob != null && Math.abs(p.prob - 0.5) < Math.abs((acc?.prob ?? Infinity) - 0.5) ? p : acc), null);
  return best?.level ?? null;
}

/**
 * The P(touch) chart series for a DIRECTIONAL-TOUCH market (Bug 3, 2026-07-06): the barrier PRICE
 * midpoint is a dollar value and charting it put "$6.02K"-style labels on the Y axis — the chart
 * now plots the touch PROBABILITIES themselves. One line per quoted side — P(touch ≥ L_hi) from
 * high_series and P(touch ≤ L_lo) from low_series, each tracked at the representative level picked
 * from the LATEST snapshot (nearest-50% strike) across all days; a one-sided market (HIGH-only /
 * LOW-only) gets its single line, clearly labelled. Lean {date,value}[] only — serializable.
 * Returns null for non-touch rows, <2 days, or when neither side has a pickable level.
 * @param {Array<object>} history readHistoryLean rows (shape 'directional_touch')
 * @param {{ unit?: string }} [opts] the market's ladder unit for the line labels ('' | 'K' | 'T' | '%')
 * @returns {{ dual: false, probLines: Array<{key: string, label: string, threshold: number, points: Array<{date: string, value: number}>}>, valueLines: [], lowDays: string[] } | null}
 */
export function deriveTouchSeries(history, { unit = '' } = {}) {
  const rows = ordered(history);
  if (rows.length < 2) return null;
  if (rows[rows.length - 1].kind !== 'directional_touch') return null;
  const latest = rows[rows.length - 1].record?.snapshot?.derived ?? {};
  const pfx = unit === '%' ? '' : '$';
  const mkLine = (side, seriesKey) => {
    const level = pickTouchLevel(latest[seriesKey]);
    if (level == null) return null;
    const points = rows
      .map((r) => {
        const hit = (r.record?.snapshot?.derived?.[seriesKey] ?? []).find((p) => p?.level === level);
        return hit && hit.prob != null ? { date: r.snapshot_date, value: hit.prob } : null;
      })
      .filter(Boolean);
    if (points.length === 0) return null;
    const label = side === 'high' ? `P(touch ≥ ${pfx}${level}${unit})` : `P(touch ≤ ${pfx}${level}${unit})`;
    return { key: side, label, threshold: level, points };
  };
  const probLines = [mkLine('high', 'high_series'), mkLine('low', 'low_series')].filter(Boolean);
  if (probLines.length === 0) return null;
  const lowDays = rows.filter((r) => r.confidence_tier === 'low').map((r) => r.snapshot_date);
  return { dual: false, probLines, valueLines: [], lowDays };
}
