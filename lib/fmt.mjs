// lib/fmt.mjs — THE display formatter (PR 3.2, CQ P2-3; VX P2-5, P2-6, P2-10). PURE and client-safe: no env, no
// I/O, no Date.now() unless a caller asks for relative time, no locale (output is identical on server and client, so
// it is hydration-safe). Imports only core/timing/day.js (pure).
//
// Rule from now on: components and pages import ONLY this module for number / money / percent / share / cents /
// date formatting; a lib/*-format.mjs module builds domain strings from these primitives. TSX maps booleans and
// strings a format module computed; it does not format numbers itself (test/fmt.test.js greps for local helpers).
//
// Standards (one place):
//   - missing (null / undefined / NaN / ±Infinity) → "—" (DASH);
//   - thousands separators everywhere: 1,234,567;
//   - negatives use the minus sign U+2212 ("−$3.00"); a value that rounds to zero carries no sign;
//   - percent: whole by default, and a small positive never reads as a zero: "<1%" (with `digits: 1`, "<0.1%");
//     where the UI deliberately shows decimals (calibration rates "99.7%") pass `digits`;
//   - money: "$1,234.50"; `sign: true` adds "+" to a positive ("+$1,234.50");
//   - dates: "Dec 17, 14:47 UTC" (fmtDateTime); relative time ("5 min ago") is for a `title` attribute only.
import { fmtDay as coreFmtDay } from '../core/timing/day.js';

export const DASH = '—';
const MINUS = '−';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A finite number, or null (null / undefined / '' / NaN / ±Infinity / non-numeric). */
export function finite(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

const group = (intDigits) => intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** |n| to `digits` decimals with thousands separators, plus the sign prefix ('' / '−' / '+'). */
function parts(n, digits, sign) {
  const [i, f] = Math.abs(n).toFixed(digits).split('.');
  const zero = Number(`${i}.${f ?? '0'}`) === 0;
  const pre = zero ? '' : n < 0 ? MINUS : sign ? '+' : '';
  return { pre, body: `${group(i)}${f ? `.${f}` : ''}` };
}

/**
 * A plain number: 1234.5 → "1,235"; { digits: 2 } → "1,234.50"; { sign: true } → "+1,235".
 * @param {unknown} v @param {{ digits?: number, sign?: boolean }} [o]
 */
export function fmtNum(v, { digits = 0, sign = false } = {}) {
  const n = finite(v);
  if (n == null) return DASH;
  const { pre, body } = parts(n, digits, sign);
  return `${pre}${body}`;
}

/**
 * Dollars: 1234.5 → "$1,234.50", −3 → "−$3.00", { sign: true } → "+$1,234.50", { digits: 0 } → "$1,235".
 * `floor: true`: a positive below one unit of the last digit reads "<$0.01" (never a misleading "$0.00").
 * @param {unknown} v @param {{ digits?: number, sign?: boolean, floor?: boolean }} [o]
 */
export function fmtUsd(v, { digits = 2, sign = false, floor = false } = {}) {
  const n = finite(v);
  if (n == null) return DASH;
  const min = 10 ** -digits;
  if (floor && n > 0 && n < min) return `${sign ? '+' : ''}<$${min.toFixed(digits)}`;
  const { pre, body } = parts(n, digits, sign);
  return `${pre}$${body}`;
}

/** A compact dollar volume: "$3.6M" / "$820K" / "$1.2B" / "$42"; missing → "—". @param {unknown} v */
export function fmtUsdCompact(v) {
  const n = finite(v);
  if (n == null) return DASH;
  const a = Math.abs(n);
  const pre = n < 0 ? MINUS : '';
  if (a >= 1e9) return `${pre}$${(a / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${pre}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${pre}$${Math.round(a / 1e3)}K`;
  return `${pre}$${Math.round(a)}`;
}

/**
 * A probability / rate in 0..1 as percent: 0.5 → "50%", 0.004 → "<1%", 0 → "0%", { digits: 1 } 0.997 → "99.7%",
 * { sign: true } 0.07 → "+7%". `floor: false` disables the "<x%" marker (then 0.004 → "0%").
 * @param {unknown} p @param {{ digits?: number, sign?: boolean, floor?: boolean }} [o]
 */
export function fmtPct(p, { digits = 0, sign = false, floor = true } = {}) {
  const n = finite(p);
  if (n == null) return DASH;
  const v = n * 100;
  const min = 10 ** -digits;
  if (floor && v > 0 && v < min) return `${sign ? '+' : ''}<${min.toFixed(digits)}%`;
  const { pre, body } = parts(v, digits, sign);
  return `${pre}${body}%`;
}

/**
 * A calibration price or rate the reader compares (bin rates and intervals, mean ask paid, predicted rates): never
 * hidden behind "<1%". One decimal from 1% up, two decimals below: 0.534 → "53.4%", 0.0053 → "0.53%",
 * 0.003 → "0.30%", 0 → "0.00%"; only a positive below 0.01% reads "<0.01%". "<1%" stays for whole-percent
 * hero / summary displays (fmtPct).
 * @param {unknown} p
 */
export function fmtRate(p) {
  const n = finite(p);
  if (n == null) return DASH;
  const v = Math.abs(n * 100);
  const digits = v >= 1 ? 1 : 2;
  return fmtPct(n, { digits });
}

/**
 * A change of a probability, in percentage points: 0.07 → "+7.0pp", −0.203 → "−20.3pp", 0 → "0.0pp";
 * { space: true } → "+7.0 pp" (the track record's per-share means).
 * @param {unknown} delta @param {{ digits?: number, sign?: boolean, space?: boolean }} [o]
 */
export function fmtPp(delta, { digits = 1, sign = true, space = false } = {}) {
  const n = finite(delta);
  if (n == null) return DASH;
  const { pre, body } = parts(n * 100, digits, sign);
  return `${pre}${body}${space ? ' ' : ''}pp`;
}

/**
 * A per-share price in cents: 0.08 → "8.0¢", 0.0004 → "<0.1¢" (a small positive never reads as zero), 0 → "0.0¢".
 * Negative values keep the historical hyphen form (−0.0004 → "-0.0¢"), pinned by test/screener-read.test.js.
 * @param {unknown} v @param {{ digits?: number }} [o]
 */
export function fmtCents(v, { digits = 1 } = {}) {
  const n = finite(v);
  if (n == null) return DASH;
  const c = n * 100;
  const min = 10 ** -digits;
  if (c > 0 && c < min) return `<${min.toFixed(digits)}¢`;
  return `${c.toFixed(digits)}¢`;
}

/**
 * A share count: whole shares with separators from 1,000 up ("144,016"), up to 2 decimals below ("12.35", "100").
 * @param {unknown} v
 */
export function fmtShares(v) {
  const n = finite(v);
  if (n == null) return DASH;
  if (Math.abs(n) >= 1000) return fmtNum(n);
  const r = Math.round(n * 100) / 100;
  return r < 0 ? `${MINUS}${Math.abs(r)}` : String(r);
}

/**
 * A value in a ladder's unit (lib/format-detail.mjs unitFromLadder): '%' → "1.03%" (no "$", no scaling); a money
 * unit ('T' / 'B' / 'M' / 'K' / '') → "$2.10T". { sign: true } → "+$0.12T" / "−$0.12T". Missing → "—".
 * @param {unknown} v @param {string} unit @param {{ digits?: number, sign?: boolean }} [o]
 */
export function fmtUnit(v, unit, { digits = 2, sign = false } = {}) {
  const n = finite(v);
  if (n == null) return DASH;
  const { pre, body } = parts(n, digits, sign);
  return unit === '%' ? `${pre}${body}%` : `${pre}$${body}${unit ?? ''}`;
}

/** A decimal with fixed digits and separators (prices 0.123, entropy 0.62); missing → "—". */
export const fmtDec = (v, digits = 2) => fmtNum(v, { digits });

const toMs = (t) => {
  if (t instanceof Date) return t.getTime();
  if (typeof t === 'number') return Number.isFinite(t) ? t : NaN;
  return Date.parse(t ?? '');
};
const p2 = (n) => String(n).padStart(2, '0');

/**
 * THE date-time standard: "2026-12-17T14:47:09Z" → "Dec 17, 14:47 UTC"; { year: true } → "Dec 17, 2026, 14:47 UTC".
 * Unparseable / missing → "—". @param {string | number | Date | null | undefined} t @param {{ year?: boolean }} [o]
 */
export function fmtDateTime(t, { year = false } = {}) {
  const ms = toMs(t);
  if (!Number.isFinite(ms)) return DASH;
  const d = new Date(ms);
  const y = year ? `, ${d.getUTCFullYear()}` : '';
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}${y}, ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} UTC`;
}

/**
 * Relative time for a `title` attribute: "just now", "5 min ago", "3h ago", "2d ago", "in 4h". Unparseable → ''.
 * @param {string | number | Date | null | undefined} t @param {number} [nowMs]
 */
export function fmtRelative(t, nowMs = Date.now()) {
  const ms = toMs(t);
  if (!Number.isFinite(ms) || !Number.isFinite(nowMs)) return '';
  const diff = nowMs - ms;
  const a = Math.abs(diff);
  const s = Math.round(a / 1000);
  let txt;
  if (s < 45) return 'just now';
  if (s < 90 * 60) txt = `${Math.max(1, Math.round(s / 60))} min`;
  else if (s < 48 * 3600) txt = `${Math.round(s / 3600)}h`;
  else txt = `${Math.round(s / 86400)}d`;
  return diff >= 0 ? `${txt} ago` : `in ${txt}`;
}

/** A calendar day: 'YYYY-MM-DD' (or ISO; only the date part is read) → "Dec 31, 2026". The core's own format. */
export const fmtDay = coreFmtDay;

/**
 * A short calendar day for chart ticks: 'YYYY-MM-DD' → "Jun 15" ({ year: true } → "Jun 15, 2026"). No Date
 * construction; unparseable input returns as-is (never throws).
 * @param {string | null | undefined} date @param {{ year?: boolean }} [o]
 */
export function fmtDayShort(date, { year = false } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '');
  if (!m) return date ?? '';
  const mon = MONTHS[Number(m[2]) - 1] ?? m[2];
  const day = Number(m[3]);
  return year ? `${mon} ${day}, ${m[1]}` : `${mon} ${day}`;
}

/** An age in seconds: 30 → "30s", 300 → "5m", 7200 → "2h"; missing → "—". */
export function fmtAge(sec) {
  if (sec == null || !Number.isFinite(sec)) return DASH;
  if (sec < 90) return `${Math.max(0, Math.round(sec))}s`;
  if (sec < 5400) return `${Math.round(sec / 60)}m`;
  return `${Math.round(sec / 3600)}h`;
}

/** Days to an end: 0.04 → "<0.1", 3.25 → "3.3", 30 → "30"; missing → "—". */
export const fmtDays = (v) => (v == null ? DASH : v > 0 && v < 0.1 ? '<0.1' : v < 10 ? v.toFixed(1) : Math.round(v).toString());

/** A duration in minutes: 13 → "13 min", 310 → "5h 10m", 7250 → "5d 0h"; missing → "—". */
export function fmtMinutes(m) {
  if (m == null || !Number.isFinite(m)) return DASH;
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}
