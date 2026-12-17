// lib/deadline-cdf-format.mjs — pure display copy for the deadline_cdf ("when will it happen") market view.
// Client-safe (no I/O). Every string here only restates what the record computed: windows, median and band are
// indices into derived.windows and are shown exactly as given (no interpolation, no adjusting a band that does not
// bracket its median).

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD' (or an ISO datetime; only the date part is read, so no timezone drift) → 'Mon D, YYYY'. */
export function fmtDay(iso) {
  if (iso == null) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (!m) return String(iso);
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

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
