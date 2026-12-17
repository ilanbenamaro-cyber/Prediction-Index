// core/timing/legs.js — the calendar deadline of one "by <date>" ladder leg.
//
// A leg's deadline is the question's date at 11:59 PM America/New_York (month-only → last day of
// the month; year-only → Dec 31; "before X" → the day before X). parseByDeadline only gates that the
// question is deadline-shaped; the real calendar date is computed here (its key uses day 28 for
// month-only, and it reads "Mar 31, 2027" as a bare year — so the date token is parsed strictly).
// Anything not recognised exactly is excluded as 'unparsed' rather than guessed.

import { parseByDeadline } from '../categorical.js';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december'];
const END_DATE_TOLERANCE_MS = 2 * 24 * 3600 * 1000;

const etFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' });

/** UTC ms of 23:59 ET on the given calendar day (y, m = 1..12, d). */
function endOfDayEtMs(y, m, d) {
  // Offset sampled at midday ET: DST switches at 2 AM, so it is the offset in force at 23:59.
  const part = etFormat.formatToParts(new Date(Date.UTC(y, m - 1, d, 17))).find((p) => p.type === 'timeZoneName').value;
  const hours = Number(/GMT([+-]\d+)/.exec(part)[1]);
  return Date.UTC(y, m - 1, d, 23, 59) - hours * 3600 * 1000;
}

function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

/** The question's date token → { y, m, d } (calendar day), or null. */
function parseDay(question) {
  const lower = String(question ?? '').toLowerCase();
  const kw = lower.match(/\b(by|before)\b([^?]*)/);
  if (!kw) return null;
  const before = kw[1] === 'before';
  const s = kw[2];
  // "before the end of X" is ambiguous (which instant is excluded?): doubt rejects, never guesses.
  if (before && /\bend of\b/.test(s)) return null;
  let y, m, d, exactDay = false, yearOnly = false;
  const eo = s.match(/end of (\d{4})/);
  const mo = s.match(new RegExp(`\\b(${MONTHS.join('|')})\\b\\s*(?:(\\d{1,2})(?:st|nd|rd|th)?(?!\\d))?\\s*,?\\s*(\\d{4})\\b`));
  if (eo) { y = Number(eo[1]); m = 12; d = 31; yearOnly = true; }
  else if (mo) {
    y = Number(mo[3]); m = MONTHS.indexOf(mo[1]) + 1;
    if (mo[2]) { d = Number(mo[2]); exactDay = true; } else d = daysInMonth(y, m);
  } else if (/^\s*\d{4}\s*$/.test(s)) { y = Number(s); m = 12; d = 31; yearOnly = true; }
  else return null;
  if (d < 1 || d > daysInMonth(y, m)) return null;
  if (before) {
    // "before X": X is the first instant excluded. For month/year-only X we treat X as the START of
    // that period (before 2028 → Dec 31 2027); for an exact day, the day before.
    const start = exactDay ? new Date(Date.UTC(y, m - 1, d)) : new Date(Date.UTC(y, yearOnly ? 0 : m - 1, 1));
    start.setUTCDate(start.getUTCDate() - 1);
    return { y: start.getUTCFullYear(), m: start.getUTCMonth() + 1, d: start.getUTCDate() };
  }
  return { y, m, d };
}

/**
 * legDeadline(question, endDate) → { iso, ms } | { excluded: 'unparsed' | 'end_date_mismatch' }.
 * iso = YYYY-MM-DD of the ET calendar day; ms = that day 23:59 America/New_York as UTC ms.
 * endDate (gamma, ISO string or null) is a cross-check only: more than 2 days away → excluded.
 */
export function legDeadline(question, endDate) {
  if (!parseByDeadline(question)) return { excluded: 'unparsed' };
  const day = parseDay(question);
  if (!day) return { excluded: 'unparsed' };
  const ms = endOfDayEtMs(day.y, day.m, day.d);
  if (endDate != null) {
    const end = Date.parse(endDate);
    if (Number.isFinite(end) && Math.abs(end - ms) > END_DATE_TOLERANCE_MS) return { excluded: 'end_date_mismatch' };
  }
  const pad = (n) => String(n).padStart(2, '0');
  return { iso: `${day.y}-${pad(day.m)}-${pad(day.d)}`, ms };
}

/** A stored 'YYYY-MM-DD' leg deadline → { iso, ms } (23:59 America/New_York), or null if malformed. */
export function deadlineFromIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  return { iso, ms: endOfDayEtMs(y, mo, d) };
}
