// lib/categorical-dates.mjs — display-side reading of a GUARDED categorical board whose outcomes are dates
// (an unproven deadline ladder: the D37 proof failed, so the board is shown as separate dated markets).
// Pure; formats stored values only (D3, D15: nothing new is stored). Used by components/zones/CategoricalDetailView.tsx.
import { parseByDeadline } from '../core/categorical.js';

export const UNPROVEN_DATES_LABEL = 'DATES NOT PROVEN';
export const UNPROVEN_DATES_NOTICE = 'These dates couldn’t be proven to share rules, so they are shown as separate markets.';

const ymd = (iso) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
};

/** A date key (yyyymmdd) read from the outcome's TEXT: the stored question deadline ("by/before <date>"), else the
 *  label read as a date ("December 31, 2026"). A yearless text date takes its year from the leg's gamma endDate.
 *  null when the text names no date. */
export function outcomeDateKey(o) {
  const fromQ = Number.isFinite(o?.deadline) && o.deadline > 0 ? o.deadline : null;
  const lab = o?.label != null ? parseByDeadline(`by ${o.label}`) : null;
  const fromL = lab ? lab.key : null;
  const textKey = [fromQ, fromL].find((k) => k != null && k >= 10000) ?? fromQ ?? fromL;
  if (textKey == null) return null;
  if (textKey >= 10000) return textKey;
  // yearless (month/day only): order by the leg's own end date when gamma gives one, else by month/day
  return ymd(o?.leg_end_date) ?? textKey;
}

/** True for a guarded board (not single-priced) whose every outcome names a date in its text, with >= 2 distinct
 *  dates: an unproven deadline ladder. */
export function isUnprovenDateLadder(verdict, outcomes) {
  if (verdict == null || verdict === 'exclusive' || verdict === 'insufficient_outcomes') return false;
  if (!Array.isArray(outcomes) || outcomes.length < 2) return false;
  const keys = outcomes.map(outcomeDateKey);
  if (keys.some((k) => k == null)) return false;
  return new Set(keys).size >= 2;
}

/** The outcomes in date order (earliest first); ties keep their order. */
export function dateOrdered(outcomes) {
  return (outcomes ?? [])
    .map((o, i) => ({ o, i, k: outcomeDateKey(o) ?? Infinity }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.o);
}

/** Display narrative for an unproven date ladder (replaces the guarded "not mutually exclusive, raw sum" text):
 *  each date at its raw price, in date order, then the confidence tiers. */
export function dateLadderNarrative(outcomes, confidence) {
  const pct = (p) => (p == null || !Number.isFinite(p) ? 'no price' : `${(p * 100).toFixed(1)}%`);
  const rows = dateOrdered(outcomes)
    .map((o) => `${o.label} ${pct(o.raw_probability)}`)
    .join('; ');
  const rel = confidence?.reliability?.tier,
    liq = confidence?.liquidity?.tier;
  const tail = rel && liq ? ` Reliability is ${rel}; liquidity is ${liq}.` : '';
  return `Each date is a separate market, shown at its raw price: ${rows}.${tail}`;
}
