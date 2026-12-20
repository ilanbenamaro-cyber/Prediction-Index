// lib/calibration-format.mjs — calibration screener/panel view models (CLIENT-SAFE, pure).
// Every surface carries LABEL. A bin that is not live never shows a rate (D16): collecting / unconfirmed show
// status and n only. NO rows show the NO side's view: rate 1 − r and interval [1 − hi, 1 − lo].
//
// Rule (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed (tones, wording, what shows);
// number and date primitives come from lib/fmt.mjs.
import { fmtDateTime, fmtNum } from './fmt.mjs';
import { isStale, staleBanner, polymarketUrl, DUST_USD } from './screener-format.mjs';
import { buyLines, feeModelLine } from './edge-format.mjs';

export const LABEL = 'statistical, not guaranteed';
export const CATEGORIES = ['sports', 'crypto', 'finance_econ', 'politics', 'culture_tech', 'other'];
/** v1's 12 bands (bins built before calibration v2). New code labels a band from its bins' own bands: bandLabel(). */
export const BAND_LABELS = ['0–5%', '5–10%', '10–20%', '20–30%', '30–40%', '40–50%', '50–60%', '60–70%', '70–80%', '80–90%', '90–95%', '95–100%'];

const pct = (x) => String(Math.round(x * 1000) / 10); // 0.075 -> "7.5", 0.03 -> "3"
/** "3–5%" for band 3 of [0, .01, .02, .03, .05, …]; null when the band is not one of `bands`. */
export function bandLabel(band, bands) {
  if (!Number.isInteger(band) || !Array.isArray(bands) || band < 0 || band >= bands.length - 1) return null;
  return `${pct(bands[band])}–${pct(bands[band + 1])}%`;
}
/** PR 5.6: a band as the given side sees it. YES: bandLabel(); NO: the mirrored NO-price range ("90–92.5%" for the
 *  YES band 7.5–10%), since a NO share costs 1 − the YES price. null when the band is not one of `bands`. */
export function bandLabelFor(band, bands, side) {
  if (side !== 'NO') return bandLabel(band, bands);
  if (bandLabel(band, bands) == null) return null;
  return `${pct(1 - bands[band + 1])}–${pct(1 - bands[band])}%`;
}
export const HORIZON_LABELS = { H1: '≤ 3 days to end', H2: '4–14 days to end', H3: '15–60 days to end' };
export const CONCENTRATION_NOTE = 'Rows of the same event resolve together: their outcomes are correlated.';

/** The side's view of a bin: YES as stored; NO mirrored. */
export function sideView(bin, side) {
  if (!bin || bin.rate == null) return { rate: null, lo: null, hi: null };
  return side === 'NO' ? { rate: 1 - bin.rate, lo: 1 - bin.hi, hi: 1 - bin.lo } : { rate: bin.rate, lo: bin.lo, hi: bin.hi };
}

export function toCalRow(s, nowMs = Date.now()) {
  const t = Date.parse(s.computedAt);
  const stale = isStale(s.computedAt, nowMs);
  const v = sideView(s.bin, s.side);
  return {
    id: s.id, marketId: s.marketId, eventId: s.eventId ?? null, question: s.question ?? s.marketId,
    eventTitle: s.eventTitle ?? null, polymarketUrl: polymarketUrl(s.eventSlug, s.slug),
    evUsd: s.evPerShare * s.shares,
    side: s.side, ask: s.ask, rate: v.rate, lo: v.lo, hi: v.hi, n: s.bin?.n ?? null,
    evPerShare: s.evPerShare, edgeAtBound: s.edgeAtBound, shares: s.shares, sizeUsd: s.shares * s.perShareCost,
    daysToEnd: s.daysToEnd, category: s.category, binKey: s.binKey,
    ageSec: Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 1000)) : null,
    stale, tradable: s.tradable === true && !stale, reason: s.reason ?? null,
    href: `/calibration/${encodeURIComponent(s.marketId)}`,
  };
}

/** @param {object[]} rows
 *  @param {{ category?: string, side?: string, minEvCents?: number, minSizeUsd?: number, minEvUsd?: number, withinDays?: number,
 *    includeUntradable?: boolean }} [filters] */
export function filterCalRows(rows, { category, side, minEvCents, minSizeUsd, minEvUsd, withinDays, includeUntradable } = {}) {
  return rows.filter((r) => {
    if (!includeUntradable && !r.tradable) return false;
    if (minEvUsd != null && !(r.evUsd >= minEvUsd)) return false;
    if (category && r.category !== category) return false;
    if (side && r.side !== side) return false;
    if (minEvCents != null && r.evPerShare * 100 < minEvCents) return false;
    if (minSizeUsd != null && r.sizeUsd < minSizeUsd) return false;
    if (withinDays != null && (r.daysToEnd == null || r.daysToEnd > withinDays)) return false;
    return true;
  });
}

/** Tradable first, then expected dollars desc, then EV/share, then id (stable). */
export function sortCalRows(rows) {
  return [...rows].sort((a, b) => (Number(b.tradable) - Number(a.tradable)) || ((b.evUsd ?? 0) - (a.evUsd ?? 0)) || (b.evPerShare - a.evPerShare) || (a.id < b.id ? -1 : 1));
}

export function eventCounts(rows) {
  const m = new Map();
  for (const r of rows) if (r.eventId) m.set(r.eventId, (m.get(r.eventId) ?? 0) + 1);
  return m;
}

export function calHeader({ binsVersion, marketCount, splitDate }) {
  if (!binsVersion) return `CALIBRATION · ${LABEL} · no bins yet`;
  const n = Number.isFinite(marketCount) ? fmtNum(marketCount) : '?';
  return `CALIBRATION · ${LABEL} · bins v${binsVersion ?? '—'} · ${n} resolved markets · split ${String(splitDate ?? '').slice(0, 10) || '—'}`;
}

/** "2026-12-17T14:47:09Z" -> "Dec 17, 14:47 UTC" (lib/fmt.mjs); absent / unparseable -> null (the caller says "unknown"). */
/** PR 4.2: the ticket line and fee line for a current signal (top-up rows only; [] for older signals).
 *  @returns {{field: string, text: string, faint: boolean}[]} */
export function calFeeLines(s) {
  const out = [];
  const t = buyLines(s);
  if (t) out.push({ field: 'buy-line', text: t[0].text, faint: false });
  const fl = feeModelLine(s);
  if (fl) out.push({ field: 'fee-line', text: fl.line, faint: true });
  return out;
}

export function fmtBinsAsOf(iso) {
  return Number.isFinite(Date.parse(iso ?? '')) ? fmtDateTime(iso) : null;
}

/** Calibration panel for one side of one market. Only a live bin carries numbers. */
export function panelModel({ bin, side, ask }) {
  if (!bin) return { status: 'no_bin', n: null, rate: null, lo: null, hi: null, ask: ask ?? null, label: LABEL };
  if (bin.status !== 'live') return { status: bin.status, n: bin.n ?? 0, rate: null, lo: null, hi: null, ask: ask ?? null, label: LABEL };
  const v = sideView(bin, side);
  let position = null;
  if (ask != null) position = ask < v.lo ? 'below_interval' : ask > v.hi ? 'above_interval' : 'inside_interval';
  return { status: 'live', n: bin.n, ...v, direction: bin.direction, ask: ask ?? null, position, label: LABEL };
}

export function buildCalRows(dbRows, filters = {}, nowMs = Date.now()) {
  let newest = null;
  for (const r of dbRows) {
    const c = Date.parse(r.signal?.computedAt ?? '');
    if (Number.isFinite(c) && (newest === null || c > newest)) newest = c;
  }
  const rows = sortCalRows(filterCalRows(dbRows.map((r) => toCalRow(r.signal, nowMs)), filters));
  const newestComputedAt = newest === null ? null : new Date(newest).toISOString();
  return { rows, events: eventCounts(rows), newestComputedAt, banner: staleBanner(newestComputedAt, nowMs) };
}

/** URL search params → filters (strict; unknown/invalid dropped). */
export function parseCalParams(sp = {}) {
  const num = (v) => {
    if (v == null || String(v).trim() === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const f = {};
  if (CATEGORIES.includes(sp.category)) f.category = sp.category;
  if (sp.side === 'YES' || sp.side === 'NO') f.side = sp.side;
  const m = num(sp.min); if (m !== undefined) f.minEvCents = m;
  const s = num(sp.size); if (s !== undefined) f.minSizeUsd = s;
  const d = num(sp.days); if (d !== undefined) f.withinDays = d;
  if (sp.all === '1') f.includeUntradable = true;
  if (sp.small !== '1') f.minEvUsd = DUST_USD; // dust hidden unless asked for
  return f;
}
