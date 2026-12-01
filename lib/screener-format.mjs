// lib/screener-format.mjs — PURE, client-safe screener helpers (row mapping, filter/sort, labels,
// formatters, URL param parsing). No env, no I/O. The service-role read lives in
// lib/screener-read.mjs (server-only).
//
// The Edge has no event title, so the "event" column is the shared word-prefix of the legs'
// questions when it is >= 3 words; otherwise the first leg's full question (+N more).

const FAMILIES = ['deadline', 'threshold', 'exclusive'];
const MIN_PREFIX_WORDS = 3;
const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean);

function commonPrefixWords(questions) {
  const ws = questions.map(words);
  if (!ws.length) return [];
  const out = [];
  for (let i = 0; i < ws[0].length; i++) {
    if (ws.every((w) => w[i] === ws[0][i])) out.push(ws[0][i]); else break;
  }
  return out;
}

/** Shared prefix usable for stripping: >= 3 words and every leg keeps a non-empty remainder. */
function usablePrefix(legs) {
  const qs = legs.map((l) => l.question);
  const p = commonPrefixWords(qs);
  if (p.length < MIN_PREFIX_WORDS) return null;
  if (qs.some((q) => words(q).length <= p.length)) return null;
  return p;
}

/** Event column: shared prefix when >= 3 words; else the first leg's FULL question (+N more). */
export function eventTitle(legs) {
  const qs = legs.map((l) => l.question);
  const p = commonPrefixWords(qs);
  if (p.length >= MIN_PREFIX_WORDS) return p.join(' ');
  return legs.length > 1 ? `${qs[0] ?? ''} (+${legs.length - 1} more)` : (qs[0] ?? '');
}

/** Per-leg label: question minus a usable shared prefix; otherwise every leg's full question. */
export function legLabels(legs) {
  const p = usablePrefix(legs);
  return legs.map((l) => (p ? words(l.question).slice(p.length).join(' ') : l.question));
}

/** "YES June 30? + NO March 31?" — side + label per leg. */
export function tradeText(edge) {
  const labels = legLabels(edge.legs);
  return edge.legs.map((l, i) => `${l.side} ${labels[i]}`).join(' + ');
}

export function fmtAge(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—';
  if (sec < 90) return `${Math.max(0, Math.round(sec))}s`;
  if (sec < 5400) return `${Math.round(sec / 60)}m`;
  return `${Math.round(sec / 3600)}h`;
}

// Display formatters: a small positive gets a floor marker, never a misleading zero.
export const fmtCents = (v) => (v > 0 && v * 100 < 0.1 ? '<0.1¢' : `${(v * 100).toFixed(1)}¢`);
export const fmtPct = (v) => (v == null ? '—' : v > 0 && v * 100 < 1 ? '<1%' : `${(v * 100).toFixed(0)}%`);
export const fmtDays = (v) => (v == null ? '—' : v > 0 && v < 0.1 ? '<0.1' : v < 10 ? v.toFixed(1) : Math.round(v).toString());
export const fmtUsd = (v) => `$${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

export function toRow(edge, nowMs = Date.now()) {
  const t = Date.parse(edge.computedAt);
  return {
    id: edge.id,
    family: edge.family,
    event: eventTitle(edge.legs),
    trade: tradeText(edge),
    netPerShare: edge.netPerShare,
    annualized: edge.annualized,
    sizeUsd: edge.shares * edge.perShareCost,
    daysToResolution: edge.daysToResolution,
    ageSec: Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 1000)) : null,
    tradable: edge.tradable,
    reason: edge.reason,
    href: `/edge/${edge.id}`,
  };
}

export function filterRows(rows, { family, minNetCents, minSizeUsd, withinDays, includeUntradable } = {}) {
  return rows.filter((r) => {
    if (!includeUntradable && !r.tradable) return false;
    if (family && r.family !== family) return false;
    if (minNetCents != null && r.netPerShare * 100 < minNetCents) return false;
    if (minSizeUsd != null && r.sizeUsd < minSizeUsd) return false;
    if (withinDays != null && (r.daysToResolution == null || r.daysToResolution > withinDays)) return false;
    return true;
  });
}

/** netPerShare desc; untradable always after tradable. */
export function sortRows(rows) {
  return [...rows].sort((a, b) => (Number(b.tradable) - Number(a.tradable)) || (b.netPerShare - a.netPerShare));
}

export function buildRows(dbRows, filters = {}, nowMs = Date.now()) {
  let scannedAt = null;
  for (const r of dbRows) if (r.updated_at && (!scannedAt || Date.parse(r.updated_at) > Date.parse(scannedAt))) scannedAt = r.updated_at;
  const rows = sortRows(filterRows(dbRows.map((r) => toRow(r.edge, nowMs)), filters));
  return { rows, scannedAt: scannedAt ? new Date(scannedAt).toISOString() : null };
}

/** URL search params → filters. Strict: unknown, blank/whitespace or invalid values are dropped. */
export function parseParams(sp = {}) {
  const num = (v) => {
    if (v == null || String(v).trim() === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const f = {};
  if (FAMILIES.includes(sp.family)) f.family = sp.family;
  const m = num(sp.min); if (m !== undefined) f.minNetCents = m;
  const s = num(sp.size); if (s !== undefined) f.minSizeUsd = s;
  const d = num(sp.days); if (d !== undefined) f.withinDays = d;
  if (sp.all === '1') f.includeUntradable = true;
  return f;
}
