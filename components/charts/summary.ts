// components/charts/summary.ts — the one-sentence summaries kit charts carry as their accessible name (PR 5.2, plan
// 10.5: "YES 62% today, from 48% on Nov 17; low 41%, high 66%"). Pure string building over values the chart already
// plots; every number is formatted by the caller's formatter (lib/fmt.mjs), so nothing here computes a new figure
// beyond picking the first, last, lowest and highest of what is plotted.
import { fmtDayShort } from '@/lib/fmt.mjs';

export interface DatedValue {
  date: string;
  value: number;
}

/** Joins clauses with "; " into one sentence ending in a full stop. Empty clauses drop out. */
export function sentence(parts: (string | null | undefined | false)[]): string {
  const s = parts
    .filter((p): p is string => !!p && p.trim().length > 0)
    .map((p) => p.replace(/[.;\s]+$/, ''))
    .join('; ');
  return s ? `${s}.` : '';
}

const when = (date: string, today?: string | null) => (today && date === today ? 'today' : `on ${fmtDayShort(date, { year: false })}`);

/**
 * A dated series in one clause pair: "YES 62% today, from 48% on Nov 17; low 41%, high 66%". `today` (YYYY-MM-DD)
 * turns the last date into "today" when it matches. Points must be in date order; fewer than one gives ''.
 */
export function seriesSummary(name: string, pts: DatedValue[], fmt: (v: number) => string, today?: string | null): string {
  if (pts.length === 0) return '';
  const first = pts[0];
  const last = pts[pts.length - 1];
  let lo = first;
  let hi = first;
  for (const p of pts) {
    if (p.value < lo.value) lo = p;
    if (p.value > hi.value) hi = p;
  }
  const head =
    pts.length === 1
      ? `${name} ${fmt(last.value)} ${when(last.date, today)}`
      : `${name} ${fmt(last.value)} ${when(last.date, today)}, from ${fmt(first.value)} ${when(first.date)}`;
  return sentence([head, pts.length > 1 ? `low ${fmt(lo.value)}, high ${fmt(hi.value)}` : null]);
}

/** Several series, one sentence each, in legend order. */
export function seriesSummaries(items: { name: string; pts: DatedValue[] }[], fmt: (v: number) => string, today?: string | null): string {
  return items
    .map((s) => seriesSummary(s.name, s.pts, fmt, today))
    .filter(Boolean)
    .join(' ');
}

/** A curve over a level axis: "Chance above: 90% at $1.8T, falling to 3% at $5T; median $2.4T". */
export function curveSummary(name: string, pts: { x: string; y: string }[], verb: string, extra?: (string | null | false)[]): string {
  if (pts.length === 0) return '';
  const a = pts[0];
  const b = pts[pts.length - 1];
  const head = pts.length === 1 ? `${name}: ${a.y} at ${a.x}` : `${name}: ${a.y} at ${a.x}, ${verb} ${b.y} at ${b.x}`;
  return sentence([head, ...(extra ?? [])]);
}

/** Ranked items: "Leading: 0 cuts 99.8%, then 1 cut 0.2% and 2 cuts 0.1%; 14 outcomes in all". `items` in rank order. */
export function rankSummary(items: { label: string; value: string }[], noun: string, total = items.length): string {
  if (items.length === 0) return '';
  const [lead, ...rest] = items;
  const next = rest.slice(0, 2).map((r) => `${r.label} ${r.value}`);
  const tail = next.length === 0 ? '' : next.length === 1 ? `, then ${next[0]}` : `, then ${next[0]} and ${next[1]}`;
  return sentence([`Leading: ${lead.label} ${lead.value}${tail}`, `${total} ${noun}${total === 1 ? '' : 's'} in all`]);
}
