// lib/market-opps-format.mjs — the market page's two-way links between its table rows and the opportunities in that
// market (PR 5.4, plan 10.6): a row that an opportunity trades carries a G/S chip linking to it, and each opportunity
// in the side panel links back to the rows it trades. Pure; the page maps what this returns.
//
// Matching is by what both sides actually carry (opportunity legs keep their question and, for calibration signals,
// gamma's groupItemTitle; table rows keep their label and threshold):
//   1. the leg's groupItemTitle equals the row label (deadline dates, categorical outcomes);
//   2. a money row (ladder threshold, touch level): the one dollar amount in the leg's question equals the row's
//      level, compared in absolute dollars ("$250M" = threshold 0.25 in a B ladder);
//   3. a text row: the leg's question contains the row label as whole words ("…by December 31, 2026?").
// A leg that matches no row, or more than one, links to nothing: a wrong link is worse than none.
import { resolutionWords } from './resolution-format.mjs';

const MULT = { '': 1, K: 1e3, M: 1e6, B: 1e9, T: 1e12 };
const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9$.%]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Every dollar amount in a question, in absolute dollars ("$1.5B" → 1.5e9, "$90" → 90, "$100k" → 1e5). */
export function moneyIn(question) {
  const out = [];
  for (const m of String(question ?? '').matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)\s?([kmbt](?![a-z]))?/gi)) {
    const v = Number(m[1].replace(/,/g, ''));
    if (Number.isFinite(v)) out.push(v * (MULT[(m[2] ?? '').toUpperCase()] ?? 1));
  }
  return out;
}

const sameMoney = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const containsWords = (hay, needle) => needle && ` ${hay} `.includes(` ${needle} `);

/**
 * Rows of a ladder ({threshold, label}) in absolute dollars, for `rowOppLinks`.
 * @param {{threshold: number, label?: string}[]} markets @param {string} unit '' | 'K' | 'M' | 'B' | 'T' | '%'
 */
export function ladderRows(markets, unit) {
  const mult = MULT[unit] ?? null;
  return (markets ?? []).map((m) => ({ key: `t${m.threshold}`, label: m.label ?? '', money: mult == null ? null : m.threshold * mult }));
}

/**
 * @param {{key: string, label: string, money?: number | null}[]} rows
 * @param {any[]} items opportunity items of THIS market (lib/opportunities-format.mjs edgeItem / calItem)
 * @returns {{ byRow: Record<string, {key: string, kind: string, href: string, title: string, res?: string}[]>, byItem: Record<string, string[]> }}
 */
export function rowOppLinks(rows, items) {
  /** @type {Record<string, {key: string, kind: string, href: string, title: string, res?: string}[]>} */
  const byRow = {};
  /** @type {Record<string, string[]>} */
  const byItem = {};
  const list = rows ?? [];
  for (const it of items ?? []) {
    for (const leg of it.legs ?? []) {
      const g = norm(leg.groupItemTitle);
      const q = norm(leg.question ?? leg.label);
      const amounts = moneyIn(leg.question ?? leg.label);
      const hits = list.filter((r) => {
        if (g && g === norm(r.label)) return true;
        if (r.money != null) return amounts.length === 1 && sameMoney(amounts[0], r.money);
        return containsWords(q, norm(r.label));
      });
      if (hits.length !== 1) continue;
      const row = hits[0];
      const res = resolutionWords(leg.resolution); // PR 6.4: this row's market UMA flag, carried by the leg
      const chip = {
        key: it.key,
        kind: it.kind,
        href: oppHref(it),
        title: `${it.kind === 'guaranteed' ? 'Guaranteed' : 'Statistical'}: ${leg.side ?? ''} ${it.trade ?? it.title ?? ''}${res ? ` · ${res}` : ''}`.trim(),
        ...(res ? { res: leg.resolution } : {}),
      };
      if (!(byRow[row.key] ?? []).some((c) => c.key === it.key)) (byRow[row.key] ??= []).push(chip);
      if (!(byItem[it.key] ?? []).includes(row.key)) (byItem[it.key] ??= []).push(row.key);
    }
  }
  return { byRow, byItem };
}

/** The link to an opportunity: the home page with its drawer open (small ones included). */
export const oppHref = (it) => `/?open=${encodeURIComponent(it.key)}&small=1`;

/** The DOM id of a table row, so an opportunity can link to it (#row-…). */
export const rowAnchor = (rowKey) => `row-${String(rowKey).replace(/[^a-zA-Z0-9_-]/g, '_')}`;

/** The phone strip's summary: "2 opportunities" / "1 opportunity" / null when there are none. */
export function oppStripLabel(n) {
  if (!n) return null;
  return `${n} opportunit${n === 1 ? 'y' : 'ies'} in this market`;
}
