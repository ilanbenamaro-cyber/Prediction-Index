// lib/rail-quote.mjs — one watchlist rail row as a quote board line (PR 5.5, VX P1-10): "Fed cuts 2026 · 0 cuts 99% ·
// ▲ +0.4 pp 24h · sparkline". Pure; lib/market-scan.mjs feeds it the latest record and up to 8 days of the
// market's scalar history, and the rail only maps what it returns.
//
// Rules:
//   • every number carries its label: the value sits beside what it is the chance of (the leading outcome, "Yes",
//     "by <date>") or what it measures ("median", "range"); nothing in the rail is a bare percentage;
//   • the change is the move between the two latest daily captures one day apart, in percentage points for a
//     probability and in the market's unit for a median or a range; arrows are neutral ▲ / ▼ (ruling R3: price
//     movement is never green or red);
//   • a categorical board's change and sparkline follow the CURRENT leader only (a day led by another outcome is left
//     out rather than mixed in), so the line never jumps between outcomes;
//   • no history → no change ("24h —") and the sparkline's own "collecting" word; nothing is filled in.
import { collapseDaily, headlineValue } from '../core/history/derive.js';
import { fmtDay, fmtUnit } from './fmt.mjs';
import { unitFromLadder } from './format-detail.mjs';

const DAY = 86_400_000;
const PROB_KINDS = new Set(['binary', 'categorical', 'deadline_cdf']);

/** The scalar history columns the rail reads (no record JSONB: the sparkline needs one number per day). */
export const RAIL_HISTORY_COLS =
  'market_id, snapshot_date, snapshot_hour, source, kind, implied_median, probability, dominant_outcome, dominant_prob, touch_range_lo, touch_range_hi';
/** Days of history the rail reads: 7 for the sparkline plus one so the first day has a previous day. */
export const RAIL_DAYS = 8;

/** What the headline value is: the leading outcome, "Yes", "by <last curve date>", "median" or "range". */
export function leadLabel(kind, record) {
  const d = record?.snapshot?.derived ?? {};
  if (kind === 'binary') return 'Yes';
  if (kind === 'categorical') return d.dominant_outcome ?? d.exclusivity?.headline?.label ?? 'Leader';
  if (kind === 'deadline_cdf') {
    const leg = [...(d.legs ?? [])].reverse().find((l) => l?.adjusted_probability != null);
    return leg?.deadline ? `by ${fmtDay(leg.deadline)}` : 'chance';
  }
  if (kind === 'directional_touch') return 'range';
  return 'median';
}

/** The unit a ladder or touch value is shown in ('' | 'K' | 'M' | 'B' | 'T' | '%'). */
function unitOf(kind, record) {
  const d = record?.snapshot?.derived ?? {};
  if (kind === 'directional_touch') return d.unit ?? d.implied_range?.unit ?? '';
  return unitFromLadder(d.markets ?? d.buckets_raw ?? []);
}

/**
 * The daily headline series (ascending, one point per UTC date), from scalar history rows.
 * @param {string} kind @param {any} record the latest record @param {any[]} rows market_history rows (RAIL_HISTORY_COLS)
 */
export function railSeries(kind, record, rows) {
  const leader = kind === 'categorical' ? (record?.snapshot?.derived?.dominant_outcome ?? null) : null;
  return collapseDaily((rows ?? []).filter((r) => r?.snapshot_date))
    .filter((r) => kind !== 'categorical' || (leader != null && r.dominant_outcome === leader))
    .map((r) => ({ date: r.snapshot_date, value: headlineValue(r) }))
    .filter((p) => typeof p.value === 'number' && Number.isFinite(p.value));
}

/** "▲ +0.4 pp" / "▼ −$0.05T" / "±0.0 pp" between the last two points when they are one day apart; else null. */
export function dayChange(kind, record, series) {
  const n = series.length;
  if (n < 2) return null;
  const a = series[n - 2];
  const b = series[n - 1];
  if (Date.parse(`${b.date}T00:00:00Z`) - Date.parse(`${a.date}T00:00:00Z`) !== DAY) return null;
  const diff = b.value - a.value;
  const prob = PROB_KINDS.has(kind);
  const tiny = prob ? Math.abs(diff) < 0.0005 : Math.abs(diff) < 1e-9;
  /** @type {'up' | 'down' | 'flat'} */
  const dir = tiny ? 'flat' : diff > 0 ? 'up' : 'down';
  const arrow = dir === 'up' ? '▲' : dir === 'down' ? '▼' : '±';
  const unit = prob ? null : unitOf(kind, record);
  // a probability moves in percentage points; so does a percent-valued median (GDP growth 1.03% → "0.10 pp")
  const mag = prob ? `${(Math.abs(diff) * 100).toFixed(1)} pp` : unit === '%' ? `${Math.abs(diff).toFixed(2)} pp` : fmtUnit(Math.abs(diff), unit);
  const sign = dir === 'up' ? '+' : dir === 'down' ? '−' : '';
  return { text: dir === 'flat' ? `${arrow}${mag}` : `${arrow} ${sign}${mag}`, dir };
}

/**
 * The quote board fields of one rail row.
 * @param {string} kind markets.kind @param {any} record latest record @param {any[]} rows scalar history rows
 * @returns {{ lead_label: string, change_text: string | null, change_dir: 'up' | 'down' | 'flat', spark: { points: {date: string, value: number}[], format: 'pct' | 'unit', unit: string, name: string } }}
 */
export function railQuote(kind, record, rows) {
  const series = railSeries(kind, record, rows);
  const change = dayChange(kind, record, series);
  const prob = PROB_KINDS.has(kind);
  const lead = leadLabel(kind, record);
  return {
    lead_label: lead,
    change_text: change?.text ?? null,
    change_dir: change?.dir ?? 'flat',
    spark: {
      points: series.slice(-7),
      format: prob ? 'pct' : 'unit',
      unit: prob ? '' : unitOf(kind, record),
      name: prob ? `Chance (${lead})` : lead === 'range' ? 'Range midpoint' : 'Implied median',
    },
  };
}
