// lib/opportunities-format.mjs — the Opportunities page view model (CLIENT-SAFE, pure; design 2026-12 D31).
//
// Rules this module enforces (anti-goals of the overhaul):
//  - guaranteed (contradiction edges) and statistical (calibration signals) are NEVER mixed in one ranking or summed;
//  - the headline is the best SINGLE guaranteed edge, never a total (edges share legs, sizes are not additive);
//  - a stale quote is never tradable; dust (< DUST_USD) is hidden unless asked for;
//  - a row missing from the last scan(s) (absent_scans > 0, close grace R2) is never tradable: `missing` is set and
//    the UI says "missing at last scan" in neutral text, never in the kind's colour;
//  - stability comes only from logged events (opened events in the last 24 h) and the row's first_seen_at.
//
// Rule (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed (tones, wording, what shows);
// number and date primitives come from lib/fmt.mjs.
import {
  isStale, staleBanner, polymarketUrl, DUST_USD, tradeText, legLabels, eventTitle,
} from './screener-format.mjs';
import { sideView } from './calibration-format.mjs';
import { fmtUsd2 } from './edge-format.mjs';

export const FLICKER_REOPENS = 3; // ≥ this many `opened` events in 24 h → "flickering"
export const MISSING_TEXT = 'missing at last scan';
/** absent_scans of a list row (0 when present or unknown). */
export const absentOf = (row) => (Number.isInteger(row?.absent_scans) && row.absent_scans > 0 ? row.absent_scans : 0);
export const TOP_N = 3;
export const TYPES = ['all', 'guaranteed', 'statistical'];

const num = (v) => {
  if (v == null || String(v).trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

/**
 * URL params → filters. `type`, `min` ($), `days`, `small=1` (show under $1), `all=1` (show untradable), `open`.
 * @returns {{type: string, includeUntradable: boolean, open: string|null, minUsd?: number, withinDays?: number}}
 */
export function parseOppParams(sp = {}) {
  const f = { type: TYPES.includes(sp.type) ? sp.type : 'all', includeUntradable: sp.all === '1', open: null };
  const m = num(sp.min);
  f.minUsd = m !== undefined ? m : (sp.small === '1' ? undefined : DUST_USD);
  const d = num(sp.days);
  if (d !== undefined) f.withinDays = d;
  if (typeof sp.open === 'string' && /^[ec]:[0-9a-f]{16}$/.test(sp.open)) f.open = sp.open;
  return f;
}

/** Query string for a filter change, preserving the rest (chips are plain links). */
export function oppHref(sp, patch) {
  const q = new URLSearchParams();
  const merged = { ...sp, ...patch };
  for (const k of ['type', 'min', 'days', 'small', 'all', 'open']) {
    const v = merged[k];
    if (v != null && v !== '' && !(k === 'type' && v === 'all')) q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `/?${s}` : '/';
}

function stabilityOf(reopens, firstSeenAt, nowMs) {
  const t = Date.parse(firstSeenAt ?? '');
  return {
    label: reopens >= FLICKER_REOPENS ? 'flickering' : 'steady',
    reopens,
    openForMin: Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 60_000)) : null,
  };
}

/** One edges_list row → a guaranteed opportunity (the per-leg best ask is the row's leg_asks[i], migration 0023). */
export function edgeItem(row, { opened24h = new Map(), nowMs = Date.now() } = {}) {
  const e = row.edge;
  const labels = legLabels(e.legs);
  const stale = isStale(e.computedAt, nowMs);
  const missing = absentOf(row) > 0;
  return {
    kind: 'guaranteed', key: `e:${e.id}`, id: e.id, family: e.family,
    title: e.eventTitle || eventTitle(e.legs), trade: tradeText(e), eventSlug: e.eventSlug ?? null,
    legs: e.legs.map((l, i) => ({
      side: l.side, label: labels[i], question: l.question,
      ask: row.leg_asks?.[i] ?? null, url: polymarketUrl(e.eventSlug, l.slug),
    })),
    valueUsd: e.net, perShare: e.netPerShare, sizeUsd: e.shares * e.perShareCost,
    days: e.daysToResolution, annualized: e.annualized,
    tradable: e.tradable === true && !stale && !missing, stale, missing, absentScans: absentOf(row),
    computedAt: e.computedAt ?? null, reason: e.reason ?? null,
    url: polymarketUrl(e.eventSlug), href: `/edge/${e.id}`,
    stability: stabilityOf(opened24h.get(e.id) ?? 0, row.first_seen_at, nowMs),
  };
}

/** One calibration_list row → a statistical opportunity (the side's view of its bin). */
export function calItem(row, { opened24h = new Map(), nowMs = Date.now() } = {}) {
  const s = row.signal;
  const v = sideView(s.bin, s.side);
  const stale = isStale(s.computedAt, nowMs);
  const missing = absentOf(row) > 0;
  return {
    kind: 'statistical', key: `c:${s.id}`, id: s.id, family: 'calibration',
    title: s.question ?? s.marketId, trade: `${s.side} @ ${Number(s.ask).toFixed(3)}`, eventSlug: s.eventSlug ?? null,
    eventTitle: s.eventTitle ?? null,
    legs: [{ side: s.side, label: s.question ?? s.marketId, question: s.question ?? null, groupItemTitle: s.groupItemTitle ?? null, ask: s.ask, url: polymarketUrl(s.eventSlug, s.slug) }],
    valueUsd: s.evPerShare * s.shares, perShare: s.evPerShare, sizeUsd: s.shares * s.perShareCost,
    days: s.daysToEnd, annualized: null,
    tradable: s.tradable === true && !stale && !missing, stale, missing, absentScans: absentOf(row),
    computedAt: s.computedAt ?? null, reason: s.reason ?? null,
    url: polymarketUrl(s.eventSlug, s.slug), href: `/calibration/${encodeURIComponent(s.marketId)}`,
    bin: { rate: v.rate, lo: v.lo, hi: v.hi, n: s.bin?.n ?? null, key: s.binKey, version: s.binsVersion },
    stability: stabilityOf(opened24h.get(s.id) ?? 0, row.first_seen_at, nowMs),
  };
}

const failsExceptMin = (it, f) => (!f.includeUntradable && !it.tradable)
  || (f.withinDays != null && (it.days == null || it.days > f.withinDays));
const passes = (it, f) => !failsExceptMin(it, f) && (f.minUsd == null || it.valueUsd >= f.minUsd);
const byValue = (a, b) => (Number(b.tradable) - Number(a.tradable)) || (b.valueUsd - a.valueUsd) || (b.perShare - a.perShare) || (a.key < b.key ? -1 : 1);

/**
 * @param {{edgeRows:any[], calRows:any[], openedEdges?:Map<string,number>, openedCal?:Map<string,number>, filters:any, nowMs?:number,
 *   lastEventAt?:string|null}} a
 */
export function buildOpportunities({ edgeRows = [], calRows = [], openedEdges = new Map(), openedCal = new Map(), filters, nowMs = Date.now(), lastEventAt = null }) {
  const f = filters ?? parseOppParams({});
  const edges = edgeRows.filter((r) => r?.edge).map((r) => edgeItem(r, { opened24h: openedEdges, nowMs }));
  const cals = calRows.filter((r) => r?.signal).map((r) => calItem(r, { opened24h: openedCal, nowMs }));
  const want = (k) => f.type === 'all' || f.type === k;
  const guaranteed = want('guaranteed') ? edges.filter((it) => passes(it, f)).sort(byValue) : [];
  const statistical = want('statistical') ? cals.filter((it) => passes(it, f)).sort(byValue) : [];
  const pool = [...(want('guaranteed') ? edges : []), ...(want('statistical') ? cals : [])];
  const hiddenSmall = f.minUsd == null ? 0 : pool.filter((it) => !failsExceptMin(it, f) && !(it.valueUsd >= f.minUsd)).length;
  const hiddenUntradable = f.includeUntradable ? 0 : pool.filter((it) => !it.tradable && passes(it, { ...f, includeUntradable: true })).length;

  let newest = null;
  for (const r of edgeRows) {
    const c = Date.parse(r?.edge?.computedAt ?? '');
    if (Number.isFinite(c) && (newest === null || c > newest)) newest = c;
  }
  const newestComputedAt = newest === null ? null : new Date(newest).toISOString();
  const allItems = [...edges, ...cals];
  // The headline is the best single tradable guaranteed edge worth trading, whatever chips are on: a chip narrows the
  // list, it must not make the page claim there is nothing (review 2026-12-07).
  const best = edges.filter((it) => it.tradable && it.valueUsd >= DUST_USD).sort(byValue)[0] ?? null;
  // Scan heartbeat: open edges carry their scan time. With none open we can't tell a healthy empty scan from a dead
  // one, so the state is 'unknown' (never a red "stale" claim we can't back), with the last logged change as context.
  const lastMs = Date.parse(lastEventAt ?? '');
  const state = newestComputedAt === null ? 'unknown' : isStale(newestComputedAt, nowMs) ? 'stale' : 'live';
  return {
    best,
    guaranteedCards: guaranteed.slice(0, TOP_N),
    statisticalCards: statistical.slice(0, TOP_N),
    table: [...guaranteed, ...statistical], // grouped by kind, never ranked across kinds
    counts: {
      guaranteed: guaranteed.filter((it) => it.tradable).length,
      statistical: statistical.filter((it) => it.tradable).length,
      shown: guaranteed.length + statistical.length,
      hiddenSmall, hiddenUntradable,
    },
    scan: {
      newestComputedAt, state,
      live: state === 'live',
      ageSec: newest === null ? null : Math.max(0, Math.round((nowMs - newest) / 1000)),
      lastChangeSec: Number.isFinite(lastMs) ? Math.max(0, Math.round((nowMs - lastMs) / 1000)) : null,
      banner: state === 'stale' ? staleBanner(newestComputedAt, nowMs) : null,
    },
    openItem: f.open ? allItems.find((it) => it.key === f.open) ?? null : null,
  };
}

/** Opportunities whose event is this market page's event (market page box). */
export function forEvent(view, eventSlug) {
  if (!eventSlug) return [];
  return view.table.filter((it) => it.eventSlug === eventSlug);
}

const wordsOf = (q) => String(q ?? '').trim().split(/\s+/).filter(Boolean);

/** Short per-signal labels for the statistical items of ONE event: the leg's gamma groupItemTitle when the record
 *  carries it, else its question minus the word prefix and suffix every sibling question shares ("Will Ethereum
 *  reach $1,900 in December?" beside "…reach $800…" → "reach $1,900", keeping the shared verb before a bare
 *  amount), else the full question. A lone signal keeps
 *  its full question: with nothing to compare against, any trimming would be a guess. */
export function statLabels(items) {
  const qs = items.map((it) => wordsOf(it.legs?.[0]?.question ?? it.title));
  let pre = 0;
  let suf = 0;
  if (qs.length > 1) {
    const min = Math.min(...qs.map((w) => w.length));
    while (pre < min && qs.every((w) => w[pre] === qs[0][pre])) pre++;
    while (suf < min - pre && qs.every((w) => w[w.length - 1 - suf] === qs[0][qs[0].length - 1 - suf])) suf++;
    // keep the shared verb before a bare amount ("reach $1,900", not "$1,900"): the level alone loses its direction
    if (pre > 1 && qs.some((w) => /^[$€£↑↓<>≥≤\d]/.test(w[pre] ?? ''))) pre--;
  }
  return items.map((it, i) => {
    const g = it.legs?.[0]?.groupItemTitle;
    if (g != null && String(g).trim()) return String(g).trim();
    const core = qs[i].slice(pre, qs[i].length - suf);
    return core.length ? core.join(' ') : (it.legs?.[0]?.question ?? it.title);
  });
}

/** Market-page sidebar line per opportunity: "NO · reach $1,900 · ask 0.952 · +$551.70 exp." for a statistical
 *  signal; "<trade> · +$1.40" for a guaranteed edge (its trade text already names every leg). */
export function sidebarLines(items) {
  const stats = items.filter((it) => it.kind === 'statistical');
  const labels = new Map(statLabels(stats).map((l, i) => [stats[i].key, l]));
  const value = (v) => `${v > 0 ? '+' : ''}${fmtUsd2(v)}`;
  return items.map((it) => {
    if (it.kind !== 'statistical') return `${it.trade} · ${value(it.valueUsd)}`;
    const leg = it.legs?.[0] ?? {};
    const ask = leg.ask == null ? '—' : Number(leg.ask).toFixed(3);
    return `${leg.side} · ${labels.get(it.key)} · ask ${ask} · ${value(it.valueUsd)} exp.`;
  });
}

/** Calibration bins summary for the "more signals appear as history grows" card. */
export function binsSummary(bins) {
  const list = Array.isArray(bins) ? bins : [];
  const c = (s) => list.filter((b) => b?.status === s).length;
  return { live: c('live'), collecting: c('collecting'), unconfirmed: c('unconfirmed') };
}

// ── display decisions the page maps (PR 3.6, CQ P2-9: TSX only maps what a format module computed) ──────────────
/** The value's colour: the kind's (green guaranteed / amber statistical) only while the item is not missing (R2, R3). */
export const valueTone = (it) => (it?.missing ? '' : it?.kind === 'guaranteed' ? 'tone-g' : 'tone-s');
/** A guaranteed item's stability label colour: neutral when missing, amber when flickering, else green. */
export const stabilityTone = (it) => (it?.missing ? 'muted' : it?.stability?.label === 'flickering' ? 'tone-s' : 'tone-g');
/** Why an item is not tradable now: missing from the last scan(s) and stale are neutral / amber; else the stored reason. */
export function untradableLine(it, sentence = false) {
  if (it.missing) return { cls: 'muted', text: sentence ? `${MISSING_TEXT[0].toUpperCase()}${MISSING_TEXT.slice(1)}: not tradable now.` : `${MISSING_TEXT}: not tradable now` };
  if (it.stale) return { cls: 'tone-s', text: sentence ? 'Stale quote: not tradable now.' : 'stale quote: not tradable now' };
  return { cls: 'tone-s', text: sentence ? `Untradable: ${it.reason ?? 'unknown'}.` : `untradable: ${it.reason ?? 'unknown'}` };
}
