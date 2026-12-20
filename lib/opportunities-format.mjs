// lib/opportunities-format.mjs — the Opportunities page view model (CLIENT-SAFE, pure; design 2026-12 D31).
//
// Rules this module enforces (anti-goals of the overhaul):
//  - guaranteed (contradiction edges) and statistical (calibration signals) are NEVER mixed in one ranking or summed;
//  - the headline is the best SINGLE guaranteed edge, never a total (edges share legs, sizes are not additive);
//  - a stale quote is never tradable; dust (< DUST_USD) is hidden unless asked for;
//  - a row missing from the last scan(s) (absent_scans > 0, close grace R2) is never tradable: `missing` is set and
//    the UI says "missing at last scan" in neutral text, never in the kind's colour;
//  - stability comes only from logged events (opened events in the last 24 h) and the row's first_seen_at;
//  - carry (ruling R7, DQ P1-3, PR P1-2): the headline also needs the edge's annualized return ≥ the user's hurdle
//    (`?hurdle=`, percent per year, default HURDLE_APR_DEFAULT, labelled "your hurdle": a user choice, never a
//    "risk-free" figure we assert). Edges below it stay listed with a NEUTRAL "below hurdle" chip;
//  - dust (DQ P2-6): an edge whose first basket step is gross-positive but whose net after fees is not positive is
//    noise, hidden by default with a count (`dust=1` lists it), and never counted as "small" or "untradable";
//  - exposure (DQ P1-4): statistical signals that share a driver (the bin's category + horizon) win or lose together,
//    so the list groups them ("12 signals ≈ 1 exposure (crypto, ≤ 3 days to end)") and, inside a group, by event.
//    A group shows COUNTS only: never a summed $ or summed EV. Guaranteed edges are not grouped this way.
//
// Rule (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed (tones, wording, what shows);
// number and date primitives come from lib/fmt.mjs.
import {
  isStale, staleBanner, polymarketUrl, DUST_USD, tradeText, legLabels, eventTitle,
} from './screener-format.mjs';
import { sideView, HORIZON_LABELS } from './calibration-format.mjs';
import { edgeHeading, fillTitlePlaceholder } from './format-detail.mjs';
import { fmtUsd2 } from './edge-format.mjs';
import { fmtPct, fmtDay, fmtRate, fmtUsd } from './fmt.mjs';

export const FLICKER_REOPENS = 3; // ≥ this many `opened` events in 24 h → "flickering"
export const MISSING_TEXT = 'missing at last scan';
/** absent_scans of a list row (0 when present or unknown). */
export const absentOf = (row) => (Number.isInteger(row?.absent_scans) && row.absent_scans > 0 ? row.absent_scans : 0);
export const TOP_N = 3;
/** The opportunities CSV export (PR 6.3, app/api/export/opportunities.csv): every current row, whatever the filters. */
export const OPPS_CSV_HREF = '/api/export/opportunities.csv';
export const TYPES = ['all', 'guaranteed', 'statistical'];
const DAY_MS = 86_400_000;

// ── Carry: the user's hurdle (ruling R7) ──
/** Default hurdle, as an annual rate (4.0 %/yr). A default the user can change, not a benchmark we publish. */
export const HURDLE_APR_DEFAULT = 0.04;
export const HURDLE_MAX_PCT = 50;
/** The page's hurdle links, in percent per year (the URL param's unit). */
export const HURDLE_CHOICES_PCT = Object.freeze([0, 2, 4, 8]);
export const HURDLE_LABEL = 'your hurdle';
export const BELOW_HURDLE_TEXT = 'below hurdle';
export const HURDLE_UNKNOWN_TEXT = 'annualized unknown';
export const LOCK_NOTE = '(resolution can be later)';

/**
 * `?hurdle=` (percent per year, e.g. "4" or "6.5") → the annual rate as a fraction. Absent, empty or not a plain
 * decimal number → the default; otherwise clamped to 0–HURDLE_MAX_PCT and kept to 2 decimals of a percent.
 */
export function parseHurdle(v) {
  const s = v == null ? '' : String(v).trim();
  if (!/^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return HURDLE_APR_DEFAULT;
  const pct = Math.min(HURDLE_MAX_PCT, Math.max(0, Number(s)));
  return Math.round(pct * 100) / 10_000;
}

/** Fewest decimals (0–2) that show a percent exactly: 0.04 → 0, 0.065 → 1, 0.0235 → 2. */
const pctDigits = (apr) => [0, 1, 2].find((d) => Math.abs(Math.round(apr * 100 * 10 ** d) - apr * 100 * 10 ** d) < 1e-6) ?? 2;
/** A hurdle (fraction) as the page shows it: "4%/yr", "6.5%/yr". */
export const hurdleText = (apr) => `${fmtPct(apr, { digits: pctDigits(apr) })}/yr`;

/** An annualized return (fraction) beside a net value: "0.98%/yr", "6.10%/yr", "41.3%/yr", "−4.60%/yr"; null → "—". */
export function aprText(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${fmtPct(v, { digits: Math.abs(v * 100) < 10 ? 2 : 1 })}/yr`;
}

/** "locked until ≥ Dec 17, 2026 (resolution can be later)" for an ISO lock date; null when unknown. */
export const lockText = (iso) => (iso && Number.isFinite(Date.parse(iso)) ? `locked until ≥ ${fmtDay(iso)} ${LOCK_NOTE}` : null);

/**
 * The latest leg end date of an edge, recovered from its record: core/edges/detect.js sets daysToResolution =
 * (max leg endDate − computedAt) / day, rounded to 1e-6 day (< 0.1 s), so rounding to the second restores the date.
 * It is a lower bound on the lock-up: a market can resolve after its endDate (gotcha 4). null when unknown.
 */
export function lockedUntilOf(e) {
  const t = Date.parse(e?.computedAt ?? '');
  const d = e?.daysToResolution;
  if (!Number.isFinite(t) || typeof d !== 'number' || !Number.isFinite(d)) return null;
  return new Date(Math.round((t + d * DAY_MS) / 1000) * 1000).toISOString();
}

/**
 * Does a guaranteed item clear the hurdle? 'meets' | 'below' | 'unknown'. A zero hurdle always 'meets' (the old
 * headline rule). detect.js leaves annualized null under 1 day; then the 1-day figure is used, a LOWER bound of the
 * true rate (the real lock is shorter). Unknown end dates are 'unknown', which never headlines under a hurdle.
 */
export function hurdleStatus(it, hurdleApr) {
  if (!(hurdleApr > 0)) return 'meets';
  let apr = typeof it.annualized === 'number' && Number.isFinite(it.annualized) ? it.annualized : null;
  if (apr === null && it.days > 0 && it.days < 1 && it.perShare > 0 && it.perShareCost > 0) apr = (it.perShare / it.perShareCost) * 365;
  if (apr === null) return 'unknown';
  return apr >= hurdleApr ? 'meets' : 'below';
}

/** The neutral chip on a guaranteed edge that does not clear the hurdle (never on dust); null when none. */
export function hurdleChipText(it) {
  if (it?.kind !== 'guaranteed' || it.dust || !it.hurdle || it.hurdle === 'meets') return null;
  return it.hurdle === 'below' ? BELOW_HURDLE_TEXT : HURDLE_UNKNOWN_TEXT;
}
export const DUST_TEXT = 'dust: fees exceed the edge';

/** The hurdle control's links (0/2/4/8 %/yr; the default is the bare URL), plus the current custom value if any. */
export function hurdleLinks(sp, apr, base = '/') {
  const same = (a, b) => Math.abs(a - b) < 1e-9;
  const links = HURDLE_CHOICES_PCT.map((p) => ({
    label: hurdleText(p / 100), on: same(p / 100, apr),
    href: oppHref(sp, { hurdle: same(p / 100, HURDLE_APR_DEFAULT) ? undefined : String(p), open: undefined }, base),
  }));
  const custom = links.some((l) => l.on) ? null : hurdleText(apr);
  return { links, custom };
}

/**
 * Dust (DQ P2-6): core/edges/book.js walkBasket checks only GROSS on the first step (fees come after), and
 * detect.js stores an edge only when its gross is positive, so every stored edge with net ≤ 0 is one whose first
 * step was gross-positive and whose fees ate it. `gross` is not in the list projection (0027); when present it is
 * checked too.
 */
export function isDust(e) {
  if (!e) return false;
  if (e.gross != null && !(Number(e.gross) > 0)) return false;
  return !(Number(e.net) > 0);
}

const num = (v) => {
  if (v == null || String(v).trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

/**
 * URL params → filters. `type`, `min` ($), `days`, `small=1` (show under $1), `all=1` (show untradable), `dust=1`
 * (show dust: fees exceed the gross edge; it is untradable and under $1, but only `dust=1` lists it), `hurdle`
 * (percent per year, see parseHurdle), `open`.
 * @returns {{type: string, includeUntradable: boolean, showDust: boolean, hurdleApr: number, open: string|null,
 *   minUsd?: number, withinDays?: number}}
 */
export function parseOppParams(sp = {}) {
  const f = {
    type: TYPES.includes(sp.type) ? sp.type : 'all', includeUntradable: sp.all === '1', showDust: sp.dust === '1',
    hurdleApr: parseHurdle(sp.hurdle), open: null,
  };
  const m = num(sp.min);
  f.minUsd = m !== undefined ? m : (sp.small === '1' ? undefined : DUST_USD);
  const d = num(sp.days);
  if (d !== undefined) f.withinDays = d;
  if (typeof sp.open === 'string' && /^[ec]:[0-9a-f]{16}$/.test(sp.open)) f.open = sp.open;
  return f;
}

/** Query string for a filter change, preserving the rest (chips are plain links). `base` is the page's path ('/' in
 *  the app; the UI gallery passes its own path so its links stay inside the gallery). */
export function oppHref(sp, patch, base = '/') {
  const q = new URLSearchParams();
  const merged = { ...sp, ...patch };
  for (const k of ['type', 'min', 'days', 'small', 'all', 'dust', 'hurdle', 'sort', 'rows', 'open']) {
    const v = merged[k];
    if (v != null && v !== '' && !(k === 'type' && v === 'all')) q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

function stabilityOf(reopens, firstSeenAt, nowMs) {
  const t = Date.parse(firstSeenAt ?? '');
  return {
    label: reopens >= FLICKER_REOPENS ? 'flickering' : 'steady',
    reopens,
    openForMin: Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 60_000)) : null,
  };
}

/** PR 6.4: { resolution } for a UMA flag, {} otherwise (omitted when absent, so unflagged items are unchanged). */
const resOf = (v) => (v === 'proposed' || v === 'disputed' ? { resolution: v } : {});

/** One edges_list row → a guaranteed opportunity (the per-leg best ask is the row's leg_asks[i], migration 0023). */
export function edgeItem(row, { opened24h = new Map(), nowMs = Date.now() } = {}) {
  const e = row.edge;
  const labels = legLabels(e.legs);
  const stale = isStale(e.computedAt, nowMs);
  const missing = absentOf(row) > 0;
  return {
    kind: 'guaranteed', key: `e:${e.id}`, id: e.id, family: e.family,
    // VX P1-14: the title's "___" blank filled from the legs (lib/format-detail.mjs edgeHeading)
    title: edgeHeading(e) ?? eventTitle(e.legs), trade: tradeText(e), eventSlug: e.eventSlug ?? null,
    legs: e.legs.map((l, i) => ({
      side: l.side, label: labels[i], question: l.question,
      ask: row.leg_asks?.[i] ?? null, url: polymarketUrl(e.eventSlug, l.slug),
      ...resOf(row.leg_resolution?.[i]),
    })),
    ...resOf(row.resolution), // PR 6.4: the worst leg's UMA flag (lib/opportunities-list-read.mjs readResolution)
    valueUsd: e.net, perShare: e.netPerShare, perShareCost: e.perShareCost, sizeUsd: e.shares * e.perShareCost,
    days: e.daysToResolution, annualized: e.annualized, lockedUntil: lockedUntilOf(e), dust: isDust(e),
    aprText: aprText(e.annualized), lockText: lockText(lockedUntilOf(e)),
    tradable: e.tradable === true && !stale && !missing, stale, missing, absentScans: absentOf(row),
    computedAt: e.computedAt ?? null, reason: e.reason ?? null, firstSeenAt: row.first_seen_at ?? null,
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
    eventTitle: s.eventTitle ? fillTitlePlaceholder(s.eventTitle, null) : null, // VX P1-14: an event-level blank becomes …
    legs: [{ side: s.side, label: s.question ?? s.marketId, question: s.question ?? null, groupItemTitle: s.groupItemTitle ?? null, ask: s.ask, url: polymarketUrl(s.eventSlug, s.slug), ...resOf(row.resolution) }],
    ...resOf(row.resolution), // PR 6.4: 'proposed' (a disputed market never has a signal)
    valueUsd: s.evPerShare * s.shares, perShare: s.evPerShare, perShareCost: s.perShareCost, sizeUsd: s.shares * s.perShareCost,
    days: s.daysToEnd, annualized: null, lockedUntil: null, dust: false, hurdle: null, aprText: '—', lockText: null, hurdleChip: null,
    tradable: s.tradable === true && !stale && !missing, stale, missing, absentScans: absentOf(row),
    computedAt: s.computedAt ?? null, reason: s.reason ?? null, firstSeenAt: row.first_seen_at ?? null,
    url: polymarketUrl(s.eventSlug, s.slug), href: `/calibration/${encodeURIComponent(s.marketId)}`,
    bin: { rate: v.rate, lo: v.lo, hi: v.hi, n: s.bin?.n ?? null, key: s.binKey, version: s.binsVersion },
    stability: stabilityOf(opened24h.get(s.id) ?? 0, row.first_seen_at, nowMs),
  };
}

const outsideDays = (it, f) => f.withinDays != null && (it.days == null || it.days > f.withinDays);
const failsExceptMin = (it, f) => (!f.includeUntradable && !it.tradable) || outsideDays(it, f);
// dust is its own class: listed only with `dust=1` (then whatever its size or tradability), never by `small`/`all`
const passes = (it, f) => (it.dust
  ? f.showDust === true && !outsideDays(it, f)
  : !failsExceptMin(it, f) && (f.minUsd == null || it.valueUsd >= f.minUsd));
const byValue = (a, b) => (Number(b.tradable) - Number(a.tradable)) || (b.valueUsd - a.valueUsd) || (b.perShare - a.perShare) || (a.key < b.key ? -1 : 1);

// ── Exposure groups (DQ P1-4) ──
/** The driver of a statistical item: its bin's category and horizon (bin key `category|band|horizon`). */
export function driverOf(it) {
  const [category, , horizon] = String(it?.bin?.key ?? '').split('|');
  return { category: category || 'unknown', horizon: horizon || 'unknown' };
}
export const driverKey = (it) => {
  const d = driverOf(it);
  return `${d.category}|${d.horizon}`;
};
/** "crypto, ≤ 3 days to end"; "finance/econ, 4–14 days to end". */
export function driverLabel({ category, horizon }) {
  const cat = category === 'unknown' ? 'unknown category' : category.replace(/_/g, '/');
  return `${cat}, ${HORIZON_LABELS[horizon] ?? 'unknown horizon'}`;
}
/** The grouping key for an item's event (event slug; a signal without one is its own event). */
export const eventKeyOf = (it) => (it.eventSlug ? `ev:${it.eventSlug}` : `item:${it.key}`);
/** "12 signals ≈ 1 exposure (crypto, ≤ 3 days to end)". */
export const exposureText = (g) => `${g.signals} signal${g.signals === 1 ? '' : 's'} ≈ 1 exposure (${g.label})`;

/**
 * Statistical items → exposure groups by driver, each split by event. Order follows the input (the list's value
 * sort): a group sits where its first signal would, and so does an event inside it. Counts only, never sums.
 * @returns {Array<{key: string, category: string, horizon: string, label: string, signals: number,
 *   events: Array<{key: string, title: string, slug: string|null, items: any[]}>, items: any[]}>}
 */
export function exposureGroups(items) {
  const groups = new Map();
  for (const it of items ?? []) {
    if (it?.kind !== 'statistical') continue;
    const d = driverOf(it);
    const k = `${d.category}|${d.horizon}`;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { key: k, ...d, label: driverLabel(d), signals: 0, events: new Map(), items: [] }));
    g.signals += 1;
    g.items.push(it);
    const ek = eventKeyOf(it);
    let ev = g.events.get(ek);
    if (!ev) g.events.set(ek, (ev = { key: ek, title: it.eventTitle ?? it.title, slug: it.eventSlug ?? null, items: [] }));
    ev.items.push(it);
  }
  return [...groups.values()].map((g) => {
    const events = [...g.events.values()].map((ev) => ({ ...ev, head: `${ev.title} · ${plural(ev.items.length, 'signal')}` }));
    return { ...g, events, title: exposureText(g), sub: `${plural(events.length, 'event')} · they win or lose together` };
  });
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** The statistical section's line: "126 signals listed ≈ 2 exposures (same driver: they win or lose together)". */
export const exposureSummary = (signals, exposures) =>
  `${plural(signals, 'signal')} listed ≈ ${plural(exposures, 'exposure')} (same driver: they win or lose together)`;

/**
 * @param {{edgeRows:any[], calRows:any[], openedEdges?:Map<string,number>, openedCal?:Map<string,number>, filters:any, nowMs?:number,
 *   lastEventAt?:string|null}} a
 */
export function buildOpportunities({ edgeRows = [], calRows = [], openedEdges = new Map(), openedCal = new Map(), filters, nowMs = Date.now(), lastEventAt = null }) {
  const f = filters ?? parseOppParams({});
  const hApr = typeof f.hurdleApr === 'number' ? f.hurdleApr : HURDLE_APR_DEFAULT;
  const edges = edgeRows.filter((r) => r?.edge).map((r) => {
    const it = edgeItem(r, { opened24h: openedEdges, nowMs });
    const hurdle = hurdleStatus(it, hApr);
    return { ...it, hurdle, hurdleChip: hurdleChipText({ ...it, hurdle }) };
  });
  const cals = calRows.filter((r) => r?.signal).map((r) => calItem(r, { opened24h: openedCal, nowMs }));
  const want = (k) => f.type === 'all' || f.type === k;
  const guaranteed = want('guaranteed') ? edges.filter((it) => passes(it, f)).sort(byValue) : [];
  const statListed = want('statistical') ? cals.filter((it) => passes(it, f)).sort(byValue) : [];
  // each listed signal knows its exposure group (a card says "1 of N signals ≈ 1 exposure (…)")
  const sizes = new Map();
  for (const it of statListed) sizes.set(driverKey(it), (sizes.get(driverKey(it)) ?? 0) + 1);
  const statistical = statListed.map((it) => ({
    ...it, exposure: { key: driverKey(it), label: driverLabel(driverOf(it)), signals: sizes.get(driverKey(it)) },
  })).map((it) => ({ ...it, exposureLine: it.exposure.signals > 1 ? `1 of ${exposureText(it.exposure)}` : null }));
  const statGroups = exposureGroups(statistical);
  const all = [...(want('guaranteed') ? edges : []), ...(want('statistical') ? cals : [])];
  const pool = all.filter((it) => !it.dust);
  const hiddenSmall = f.minUsd == null ? 0 : pool.filter((it) => !failsExceptMin(it, f) && !(it.valueUsd >= f.minUsd)).length;
  const hiddenUntradable = f.includeUntradable ? 0 : pool.filter((it) => !it.tradable && passes(it, { ...f, includeUntradable: true })).length;
  const dustCount = all.filter((it) => it.dust && !outsideDays(it, f)).length;
  const hiddenDust = f.showDust ? 0 : dustCount;

  let newest = null;
  for (const r of edgeRows) {
    const c = Date.parse(r?.edge?.computedAt ?? '');
    if (Number.isFinite(c) && (newest === null || c > newest)) newest = c;
  }
  const newestComputedAt = newest === null ? null : new Date(newest).toISOString();
  const allItems = [...edges, ...cals];
  // The headline is the best single tradable guaranteed edge worth trading, whatever chips are on: a chip narrows the
  // list, it must not make the page claim there is nothing (review 2026-12-07).
  // R7: it must also clear the user's hurdle; worth-trading edges that don't are counted for the headline's copy.
  const worth = edges.filter((it) => it.tradable && it.valueUsd >= DUST_USD);
  const best = worth.filter((it) => it.hurdle === 'meets').sort(byValue)[0] ?? null;
  // Scan heartbeat: open edges carry their scan time. With none open we can't tell a healthy empty scan from a dead
  // one, so the state is 'unknown' (never a red "stale" claim we can't back), with the last logged change as context.
  const lastMs = Date.parse(lastEventAt ?? '');
  const state = newestComputedAt === null ? 'unknown' : isStale(newestComputedAt, nowMs) ? 'stale' : 'live';
  return {
    best,
    guaranteedCards: guaranteed.filter((it) => !it.dust).slice(0, TOP_N), // dust is a table row, never a card
    statisticalCards: statistical.slice(0, TOP_N),
    table: [...guaranteed, ...statistical], // grouped by kind, never ranked across kinds
    statGroups, // the statistical part of the table, by driver then event (counts only)
    counts: {
      guaranteed: guaranteed.filter((it) => it.tradable).length,
      statistical: statistical.filter((it) => it.tradable).length,
      shown: guaranteed.length + statistical.length,
      hiddenSmall, hiddenUntradable, hiddenDust, dust: dustCount,
      belowHurdle: worth.filter((it) => it.hurdle !== 'meets').length,
      signals: statistical.length, exposures: statGroups.length,
    },
    exposureSummary: statGroups.length ? exposureSummary(statistical.length, statGroups.length) : null,
    hurdle: { apr: hApr, isDefault: hApr === HURDLE_APR_DEFAULT, text: hurdleText(hApr) },
    // the headline when nothing clears: name the user's hurdle when it is what holds worth-trading edges back
    emptyHeadline: worth.some((it) => it.hurdle !== 'meets') ? `Nothing above your ${hurdleText(hApr)} hurdle right now` : 'Nothing worth trading right now',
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
/** The value's colour: the kind's (green guaranteed / amber statistical) only while the item is not missing (R2, R3)
 *  and is not dust (fees exceed the edge: a negative net is never green). */
export const valueTone = (it) => (it?.missing || it?.dust ? '' : it?.kind === 'guaranteed' ? 'tone-g' : 'tone-s');
/** A guaranteed item's stability state, never a colour (ruling R3, PR 5.1): 'missing' when absent from the last scan,
 *  'flickering' (a neutral chip) or 'steady' (plain text). */
export const stabilityTone = (it) => (it?.missing ? 'missing' : it?.stability?.label === 'flickering' ? 'flickering' : 'steady');
/** Why an item is not tradable now, as a neutral StateChip's icon + words (R3: missing, stale and untradable are never
 *  amber or red): missing from the last scan(s), a stale quote, else the stored reason. */
export function untradableLine(it, sentence = false) {
  if (it.missing) return { icon: 'missing', text: sentence ? `${MISSING_TEXT[0].toUpperCase()}${MISSING_TEXT.slice(1)}: not tradable now.` : `${MISSING_TEXT}: not tradable now` };
  if (it.stale) return { icon: 'stale', text: sentence ? 'Stale quote: not tradable now.' : 'stale quote: not tradable now' };
  return { icon: 'untradable', text: sentence ? `Untradable: ${it.reason ?? 'unknown'}.` : `untradable: ${it.reason ?? 'unknown'}` };
}

// ── PR 5.3 home layout lines (plan 10.6; audit VX P1-2, P1-3) ────────────────────────────────────────────────────
/** A rate to one decimal, for the bin-vs-price comparison: 0.997 → "99.7%" (fmtRate: two decimals below 1%). */
const rate1 = (p) => fmtRate(p);
/** "99.3–99.9": an interval's ends without the % signs (the rate beside it carries the unit). */
const rangeOf = (lo, hi) => `${rate1(lo).replace('%', '')}–${rate1(hi).replace('%', '')}`;

/**
 * A statistical card's risk line, from stored fields only: what you put at risk (the cost of the shares, the table's
 * Size), what the signal expects, and the comparison that justifies it — the bin's resolved rate (1 dp, with its
 * interval) against the price you pay:
 *   "risk $32,458.76 to make ~$1,361.91 exp." and "resolved NO 99.7% (99.3–99.9) vs pay 98.2%".
 * @returns {{ risk: string, bin: string | null }}
 */
export function statRiskLines(it) {
  const risk = `risk ${fmtUsd(it.sizeUsd, { floor: true })} to make ~${fmtUsd(it.valueUsd, { floor: true })} exp.`;
  const side = it.legs?.[0]?.side ?? null;
  const ask = it.legs?.[0]?.ask;
  const b = it.bin ?? {};
  const ok = side && [b.rate, b.lo, b.hi].every((x) => typeof x === 'number' && Number.isFinite(x)) && typeof ask === 'number';
  return { risk, bin: ok ? `resolved ${side} ${rate1(b.rate)} (${rangeOf(b.lo, b.hi)}) vs pay ${rate1(ask)}` : null };
}

/** The headline's tail after the value: "10.3%/yr · until ≥ Mar 31, 2027" (parts that are unknown drop out). */
export function bestTail(best) {
  if (!best) return null;
  const parts = [];
  if (best.annualized != null && Number.isFinite(best.annualized)) parts.push(best.aprText);
  if (best.lockedUntil) parts.push(`until ≥ ${fmtDay(best.lockedUntil)}`);
  return parts.length ? parts.join(' · ') : null;
}

/** The counts line: "2 guaranteed · 9 statistical (3 exposures)". Counts only; never a sum across kinds (D31). */
export function countsLine(counts) {
  const exp = counts.exposures > 0 ? ` (${plural(counts.exposures, 'exposure')})` : '';
  return `${counts.guaranteed} guaranteed · ${counts.statistical} statistical${exp}`;
}
