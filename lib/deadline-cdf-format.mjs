// lib/deadline-cdf-format.mjs — pure display copy for the deadline_cdf ("when will it happen") market view.
// Client-safe (no I/O). Every string here only restates what the record computed: windows, median and band are
// indices into derived.windows and are shown exactly as given (no interpolation, no adjusting a band that does not
// bracket its median).
//
// Rule (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed (tones, wording, what shows);
// number and date primitives come from lib/fmt.mjs.

import { fmtDay } from '../core/timing/day.js';
import { fmtPct } from './fmt.mjs';

export { fmtDay };

/** One window's label: from null = now; to null = "after <last date> or never". */
export function windowLabel(w) {
  if (w.to == null) return `after ${fmtDay(w.from)} or never`;
  return `${w.from == null ? 'now' : fmtDay(w.from)} – ${fmtDay(w.to)}`;
}

const windowStart = (w) => (w.from == null ? 'now' : w.to == null ? `after ${fmtDay(w.from)}` : fmtDay(w.from));
const windowEnd = (w) => (w.to == null ? `after ${fmtDay(w.from)} or never` : fmtDay(w.to));

/** The median window in words, or null when there is none (or the index is out of range). */
export function medianText(median, windows) {
  if (!median || !Array.isArray(windows) || windows.length === 0) return null;
  if (median.beyond_last) return windowLabel(windows[windows.length - 1]);
  const w = windows[median.window_index];
  if (!w) return null;
  if (w.to == null) return windowLabel(w);
  return w.from == null ? `before ${fmtDay(w.to)}` : `between ${fmtDay(w.from)} and ${fmtDay(w.to)}`;
}

/** The bid/ask median range: start of the low window → end of the high window, as given. */
export function bandText(band, windows) {
  if (!band || !Array.isArray(windows)) return null;
  const lo = windows[band.low_index];
  const hi = windows[band.high_index];
  if (!lo || !hi) return null;
  if (lo === hi) return windowLabel(lo); // one window: say it once (both ends past the last date → "after X or never")
  return `${windowStart(lo)} – ${windowEnd(hi)}`;
}

const NOT_COMPARABLE = {
  created_apart: 'created more than 10 minutes apart from the other dates, so not strictly comparable',
  end_date_mismatch: "Polymarket's end date disagrees with the question's date",
  unparsed: 'date or wording not readable',
};

export function notComparableText(reason) {
  return NOT_COMPARABLE[reason] ?? `not comparable (${reason})`;
}

/**
 * Order breaks for display. `edges` = current deadline screener edges of this event as [{ id, legIds }]; a break links
 * to the edge whose legs are exactly its pair when one exists, else to any edge of the event, else null (plain text).
 * @returns {{ earlier: string, later: string, gapPp: number, edgeId: string | null }[]}
 */
export function orderBreakItems(breaks, legs, edges) {
  const labelOf = new Map((legs ?? []).map((l) => [String(l.id), l.label]));
  const list = edges ?? [];
  return (breaks ?? []).map((b) => {
    const pair = list.find((e) => (e.legIds ?? []).map(String).includes(String(b.earlier)) && (e.legIds ?? []).map(String).includes(String(b.later)));
    const edge = pair ?? list[0] ?? null;
    return {
      earlier: labelOf.get(String(b.earlier)) ?? String(b.earlier),
      later: labelOf.get(String(b.later)) ?? String(b.later),
      gapPp: Math.round(b.gap * 1000) / 10,
      edgeId: edge ? edge.id : null,
    };
  });
}

/** History kinds whose headline is a probability (formatted in % / pp, not $value). */
export function isProbKind(kind) {
  return kind === 'binary' || kind === 'categorical' || kind === 'deadline_cdf';
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/**
 * Per-window hazard, display-side (methodology 1.21.0, DQ P1-10): the chance it happens in a window GIVEN it has not
 * happened before it, h = window probability ÷ (1 − cumulative before). Bounds, when the window has bounds and the
 * previous date's quote is known: low = bounds.low ÷ (1 − bid before), high = bounds.high ÷ (1 − ask before),
 * clamped to [0, 1] (a cumulative before of 0, at the start or after a date settled No, has no spread). The last,
 * open-ended window ("after the last date or never") has no hazard: it is not a window of time. Returns one entry
 * per window: null, or { value, low?, high? }. No interpolation (D37): only the windows the record gives.
 */
export function windowHazards(windows, legs) {
  if (!Array.isArray(windows)) return [];
  const byDate = new Map((legs ?? []).map((l) => [l.deadline, l]));
  let cum = 0;
  return windows.map((w) => {
    const before = cum;
    cum += w.probability;
    if (w.to == null) return null;
    const rest = 1 - before;
    if (!(rest > 1e-9)) return null;
    const out = { value: clamp01(w.probability / rest) };
    const prev = w.from == null ? null : byDate.get(w.from);
    const prevQ = w.from == null || prev?.settled === 'no' ? { bid: 0, ask: 0 }
      : prev && prev.bid != null && prev.ask != null ? { bid: prev.bid, ask: prev.ask } : null;
    if (w.bounds && prevQ) {
      out.low = 1 - prevQ.bid > 1e-9 ? clamp01(w.bounds.low / (1 - prevQ.bid)) : 1;
      out.high = 1 - prevQ.ask > 1e-9 ? clamp01(w.bounds.high / (1 - prevQ.ask)) : 1;
    }
    return out;
  });
}

const pct = (x) => fmtPct(x, { digits: 1 });

/** "quotes allow 3.0%–9.0%" for a window's bounds, or null. */
export function windowBoundsText(w) {
  return w?.bounds ? `quotes allow ${pct(w.bounds.low)}–${pct(w.bounds.high)}` : null;
}

/** "if not before: 12.0% (8.0%–15.0%)" for one windowHazards entry, or null. */
export function hazardText(h) {
  if (!h) return null;
  return `if not before: ${pct(h.value)}${h.low != null && h.high != null ? ` (${pct(h.low)}–${pct(h.high)})` : ''}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The leg's date beside its label, or null when the label already says that day ("December 31, 2026" next to
 *  "Dec 31, 2026" printed the date twice: VX P2-8). */
export function legDateNote(label, deadline) {
  const day = fmtDay(deadline);
  const short = String(label ?? '').replace(new RegExp(`\\b(${MONTHS.join('|')})\\b`, 'g'), (m) => m.slice(0, 3)).replace(/\s+/g, ' ').trim();
  return short === day ? null : day;
}

/** One line for the per-date 7d/30d change while either horizon is still collecting (said once, not on every row:
 *  VX P2-8), or null when both horizons have data. */
export function movementCollectingNote(movement) {
  const parts = [movement?.d7, movement?.d30]
    .map((h, i) => (h?.status === 'collecting' ? `${i === 0 ? '7d' : '30d'} needs ${h.days_needed} days (${h.days_have} so far)` : null))
    .filter(Boolean);
  return parts.length ? `Change per date: ${parts.join(', ')}.` : null;
}
