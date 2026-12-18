// core/timing/day.js — the one display format for a deadline date, shared by the record's narrative
// (core/deadline-cdf.js) and the page copy (lib/deadline-cdf-format.mjs). Pure, client-safe.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD' (or an ISO datetime; only the date part is read, so no timezone drift) → 'Mon D, YYYY'. */
export function fmtDay(iso) {
  if (iso == null) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (!m) return String(iso);
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}
