// lib/screener-format.mjs — PURE, client-safe screener helpers (row mapping, filter/sort, labels,
// formatters, URL param parsing). No env, no I/O. The service-role reads live in the server-only
// readers (e.g. lib/opportunities-list-read.mjs, lib/edge-read.mjs).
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

/** Rows whose total net profit is below this are hidden by default (display only; `small=1` shows them).
 *  A 0.2¢ edge on $15 of size is real but not worth a trader's click. */
import { DUST_USD } from '../core/record/value.js';
export { DUST_USD };

/** Polymarket link for an event (and, when known, one market of it). null when the slug is unknown. */
export function polymarketUrl(eventSlug, marketSlug) {
  if (!eventSlug) return null;
  const e = encodeURIComponent(String(eventSlug));
  return marketSlug ? `https://polymarket.com/event/${e}/${encodeURIComponent(String(marketSlug))}` : `https://polymarket.com/event/${e}`;
}

// The staleness rule lives in the client-safe lib/staleness.mjs (shared with the LiveQuote island); re-exported here
// so existing server callers are unchanged.
import { STALE_MS, isStale } from './staleness.mjs';
export { STALE_MS, isStale };
export const SIZE_NOTE = 'Rows can share legs, so sizes are not additive across rows.';

/** Page banner when the NEWEST computedAt is stale; null when fresh or there is nothing. */
export function staleBanner(newestComputedAt, nowMs = Date.now()) {
  if (newestComputedAt == null || !isStale(newestComputedAt, nowMs)) return null;
  const t = Date.parse(newestComputedAt);
  const min = Number.isFinite(t) ? `${Math.floor((nowMs - t) / 60_000)} min ago` : 'time unknown';
  return `Data is stale (last scan ${min}) — nothing here is tradable until the scan recovers.`;
}

/** Status cell: stale (neutral) > tradable (up) > untradable: <reason> (warn). Reason rendered generically. */
export function rowStatus(row) {
  if (row.stale) return { text: 'stale — not tradable now', tone: 'neutral' };
  if (row.tradable) return { text: 'tradable', tone: 'up' };
  return { text: `untradable: ${row.reason ?? 'unknown'}`, tone: 'warn' };
}

export function toRow(edge, nowMs = Date.now()) {
  const t = Date.parse(edge.computedAt);
  const stale = isStale(edge.computedAt, nowMs);
  return {
    id: edge.id,
    family: edge.family,
    event: edge.eventTitle || eventTitle(edge.legs),
    polymarketUrl: polymarketUrl(edge.eventSlug),
    netUsd: edge.net,
    trade: tradeText(edge),
    netPerShare: edge.netPerShare,
    annualized: edge.annualized,
    sizeUsd: edge.shares * edge.perShareCost,
    daysToResolution: edge.daysToResolution,
    ageSec: Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 1000)) : null,
    stale,
    tradable: edge.tradable === true && !stale, // tradable NOW: a stale quote never is
    reason: edge.reason,
    href: `/edge/${edge.id}`,
  };
}

/** @param {object[]} rows
 *  @param {{ family?: string, minNetCents?: number, minSizeUsd?: number, minNetUsd?: number, withinDays?: number,
 *    includeUntradable?: boolean }} [filters] */
export function filterRows(rows, { family, minNetCents, minSizeUsd, minNetUsd, withinDays, includeUntradable } = {}) {
  return rows.filter((r) => {
    if (!includeUntradable && !r.tradable) return false;
    if (minNetUsd != null && !(r.netUsd >= minNetUsd)) return false;
    if (family && r.family !== family) return false;
    if (minNetCents != null && r.netPerShare * 100 < minNetCents) return false;
    if (minSizeUsd != null && r.sizeUsd < minSizeUsd) return false;
    if (withinDays != null && (r.daysToResolution == null || r.daysToResolution > withinDays)) return false;
    return true;
  });
}

/** Net dollars desc (what a trader actually makes), then netPerShare; untradable always after tradable. */
export function sortRows(rows) {
  return [...rows].sort((a, b) => (Number(b.tradable) - Number(a.tradable)) || ((b.netUsd ?? 0) - (a.netUsd ?? 0)) || (b.netPerShare - a.netPerShare));
}

export function buildRows(dbRows, filters = {}, nowMs = Date.now()) {
  let scannedAt = null, newest = null;
  for (const r of dbRows) {
    if (r.updated_at && (!scannedAt || Date.parse(r.updated_at) > Date.parse(scannedAt))) scannedAt = r.updated_at;
    const c = Date.parse(r.edge?.computedAt ?? '');
    if (Number.isFinite(c) && (newest === null || c > newest)) newest = c;
  }
  const rows = sortRows(filterRows(dbRows.map((r) => toRow(r.edge, nowMs)), filters));
  const newestComputedAt = newest === null ? null : new Date(newest).toISOString();
  return {
    rows, scannedAt: scannedAt ? new Date(scannedAt).toISOString() : null,
    newestComputedAt, banner: staleBanner(newestComputedAt, nowMs),
  };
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
  if (sp.small !== '1') f.minNetUsd = DUST_USD; // dust hidden unless asked for
  return f;
}

/**
 * Read every row through a paged fetcher (PostgREST caps a response at 1000 rows). The fetcher must
 * use a stable order. Stops on the first short page; throws on any page error (never a partial list).
 * @param {(from: number, to: number) => PromiseLike<{data: any[] | null, error: {message: string, code?: string} | null}>} fetchPage
 */
export async function readAllPages(fetchPage, pageSize = 1000) {
  const out = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) throw Object.assign(new Error(error.message), { code: error.code }); // keep the code for callers
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < pageSize) return out;
  }
}
