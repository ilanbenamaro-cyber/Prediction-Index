// lib/record-format.mjs — the /track-record view model (pure, no I/O, no clock; spec §6, O1–O8).
// Server-side use: it reuses core/record/score.js (which pulls in node:crypto), so never import it from a client component.
//
// Rules this module enforces:
//  - LIVE row per (kind, signal_id, basis) = the chain tail (no other row supersedes it); superseded rows are history;
//  - counted = the signal has a qualifying event (O1/O2). Headline cards use live 'qualified' rows only; 'anchor' rows
//    are the hypothetical "not counted" list;
//  - median return and scored/hit counts use status 'scored' only (void and excluded rows are listed, never counted);
//  - NO dollar amount is ever summed across rows (O4); guaranteed and statistical are never mixed in a card or summed;
//  - "awaiting resolution" needs gamma data the page does not read, so cards carry `awaiting: null` (not shown).
// Two equivalent inputs (ruling R10): the display read (score rows without legs + signal_score_display rows +
// record_counts()), which is what the page uses, or the old full read (score rows with legs + the event logs), kept
// as the fallback when migration 0024 is absent. Both go through the same per-row "view" (payload subset, resolution
// time, first leg), so they produce the same model (test/record-display.test.js).
//
// Rule (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed (tones, wording, what shows);
// number and date primitives come from lib/fmt.mjs.
import { chainTails } from './record-chain.mjs';
import { qualifyingEvent } from '../core/record/score.js';
import { legsResolvedAt, viewFromDisplay } from './record-display.mjs';

export const RECORD_PAGE_SIZE = 50;
/** Page copy (spec §6). No date dependency (F2): the flip/$1 logging change (O3, R10) is described, not dated. */
export const RECORD_SUB_LEAD = 'Every signal we published as tradable (≥ $1), scored at its first qualifying quote.';
export const NOT_COUNTED_NOTE = 'Signals whose tradable flip or $1 crossing happened before this logging change went live left no event and are listed here.';
export const TABLE_MISSING_NOTE = 'Record table not set up yet (migration 0021).';
/** /track-record header (plan 10.6, PR 5.7). The record went live on RECORD_SINCE (D35). */
export const RECORD_LEAD = 'Every signal we logged, scored once it settled';
export const RECORD_SINCE = '2026-12-07';
/** The record CSV export (PR 6.3, app/api/export/track-record.csv). null would render no link at all (no dead placeholder). */
export const RECORD_CSV_HREF = '/api/export/track-record.csv';

/** The predicted interval bar of a bin, or null when lo/hi is unknown (never drawn from a fallback value). */
export function binInterval(predicted) {
  const lo = predicted?.lo;
  const hi = predicted?.hi;
  return typeof lo === 'number' && typeof hi === 'number' && Number.isFinite(lo) && Number.isFinite(hi) ? { lo, hi } : null;
}

const numOrNull = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const logKey = (kind, signalId) => `${kind}|${signalId}`;
const nonEmpty = (s) => (typeof s === 'string' && s.trim() !== '' ? s : null);

/** Row label: eventTitle, else the first leg's question (edge) / the question (calibration); never "undefined". */
export function rowLabel(kind, payload, signalId = '') {
  const p = payload ?? {};
  const label = kind === 'calibration'
    ? nonEmpty(p.question)
    : nonEmpty(p.eventTitle) ?? nonEmpty(Array.isArray(p.legs) ? p.legs[0]?.question : null);
  return label ?? `${kind} ${String(signalId).slice(0, 8)}`;
}

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 1e6) / 1e6;
}

/** The old read's view of a row: its event payload from the log, resolution time and first leg from its legs. */
function viewFromLog(r, log) {
  const ev = log?.events.find((e) => e.seq === Number(r.event_seq)) ?? null;
  const leg = Array.isArray(r.legs) ? r.legs[0] : null;
  return { payload: ev?.payload ?? null, resolvedAt: legsResolvedAt(r.legs), leg0: leg ?? null };
}
const NO_VIEW = Object.freeze({ payload: null, resolvedAt: null, leg0: null, missing: true });

function tableRow(r, view) {
  const payload = view.payload;
  const sha = nonEmpty(r.resolution_sha256);
  const books = nonEmpty(payload?.booksSha256);
  const href = r.kind === 'calibration'
    ? (payload?.marketId != null ? `/calibration/${encodeURIComponent(String(payload.marketId))}` : null)
    : `/edge/${r.signal_id}`;
  return {
    key: `${r.kind}|${r.signal_id}|${r.basis}`,
    kind: r.kind,
    signalId: r.signal_id,
    basis: r.basis,
    status: r.status,
    reason: r.reason ?? null,
    label: rowLabel(r.kind, payload, r.signal_id),
    family: r.kind === 'edge' ? (payload?.family ?? null) : null,
    href,
    // resolution time: the latest leg closedTime, else when it was scored
    resolvedAt: view.resolvedAt ?? r.scored_at ?? null,
    scoredAt: r.scored_at ?? null,
    shares: numOrNull(r.shares),
    cost: numOrNull(r.cost),
    fees: numOrNull(r.fees),
    paid: numOrNull(r.paid),
    pnl: numOrNull(r.pnl),
    ret: numOrNull(r.ret),
    promisedMet: r.promised_met ?? null,
    won: r.won ?? null,
    sha,
    shaShort: sha ? sha.slice(0, 12) : null,
    booksSha256: books,
    // PR 6.3 (CSV export): the bins version a statistical row was rated in (the display row / event payload), else null
    binsVersion: r.kind === 'calibration' ? nonEmpty(payload?.binsVersion) : null,
    verifyTitle: sha ? `resolution sha256 ${sha} · qualifying quote books sha256 ${books ?? 'not logged'}` : null,
    // PR 6.4: the UMA flag logged with the scored event (display v2 / the event payload), omitted when not flagged
    ...(payload?.resolution === 'proposed' || payload?.resolution === 'disputed' ? { resolution: payload.resolution } : {}),
    _id: Number(r.id),
  };
}

const newestFirst = (a, b) => (Date.parse(b.resolvedAt ?? '') || 0) - (Date.parse(a.resolvedAt ?? '') || 0)
  || (Date.parse(b.scoredAt ?? '') || 0) - (Date.parse(a.scoredAt ?? '') || 0)
  || b._id - a._id;

const isHit = (r, kind) => (kind === 'edge' ? r.promisedMet === true : r.won === true);

/** Stored counts per month the row was scored (signal_scores.scored_at, UTC 'YYYY-MM'), oldest first: status 'scored'
 *  rows only, so a month's bars add up to that month's share of the card's Scored count (RecordBars, PR 5.7). */
function byMonth(scored, kind) {
  const m = new Map();
  for (const r of scored) {
    const t = Date.parse(r.scoredAt ?? '');
    if (!Number.isFinite(t)) continue;
    const month = new Date(t).toISOString().slice(0, 7);
    const cur = m.get(month) ?? { month, scored: 0, hits: 0 };
    cur.scored += 1;
    if (isHit(r, kind)) cur.hits += 1;
    m.set(month, cur);
  }
  return [...m.values()].sort((a, b) => a.month.localeCompare(b.month));
}

function card(kind, rows, logs, openCount) {
  const mine = rows.filter((r) => r.kind === kind);
  const scored = mine.filter((r) => r.status === 'scored');
  const hit = scored.filter((r) => isHit(r, kind)).length;
  const reasons = new Map();
  for (const r of mine.filter((x) => x.status === 'excluded')) {
    const why = r.reason ?? 'no reason';
    reasons.set(why, (reasons.get(why) ?? 0) + 1);
  }
  const withRow = new Set(mine.map((r) => r.signalId));
  const open = openCount ?? logs.filter((l) => l.kind === kind && l.counted && !withRow.has(l.signalId)).length;
  const c = {
    scored: scored.length,
    promisedMetOrWon: [hit, scored.length],
    medianReturn: median(scored.map((r) => r.ret).filter((x) => x != null)),
    open,
    void: mine.filter((r) => r.status === 'void').length,
    excluded: mine.filter((r) => r.status === 'excluded').length,
    excludedReasons: [...reasons].map(([reason, n]) => ({ reason, n })),
    awaiting: null, // needs gamma (closed > 7 days, not settled); the page does not fetch gamma
    byFamily: null,
    hitRate: wilson(hit, scored.length),
    alpha: meanCI(scored.map(alphaPerShare).filter((x) => x != null)),
    verdict: null,
    byMonth: byMonth(scored, kind),
  };
  c.verdict = verdict(c.alpha, scored.length);
  if (kind === 'edge') {
    const fam = new Map();
    for (const r of scored) fam.set(r.family ?? 'unknown', (fam.get(r.family ?? 'unknown') ?? 0) + 1);
    c.byFamily = [...fam].sort((a, b) => a[0].localeCompare(b[0])).map(([family, n]) => ({ family, scored: n }));
  }
  return c;
}

/** Observed YES outcome of a scored calibration row (bought side + whether it won). */
function yesHappened(r, payload, leg) {
  const side = leg?.side ?? payload?.side;
  const won = typeof r.won === 'boolean' ? r.won : leg?.won;
  if (typeof won !== 'boolean' || (side !== 'YES' && side !== 'NO')) return null;
  return side === 'YES' ? won : !won;
}

function binsHeld(rawLive, viewOf) {
  const bins = new Map();
  for (const r of rawLive) {
    if (r.kind !== 'calibration' || r.basis !== 'qualified' || r.status !== 'scored') continue;
    const view = viewOf(r);
    const payload = view.payload;
    if (!payload?.binKey || !payload?.binsVersion || !payload.bin) continue;
    const yes = yesHappened(r, payload, view.leg0);
    if (yes == null) continue;
    const side = view.leg0?.side ?? payload.side;
    const shares = numOrNull(r.shares);
    const cost = numOrNull(r.cost);
    const ask = shares != null && shares > 0 && cost != null ? cost / shares : null;
    const k = `${payload.binsVersion}|${payload.binKey}`;
    if (!bins.has(k)) {
      bins.set(k, {
        binsVersion: payload.binsVersion, binKey: payload.binKey,
        predicted: { rate: numOrNull(payload.bin.rate), lo: numOrNull(payload.bin.lo), hi: numOrNull(payload.bin.hi) },
        observed: { k: 0, n: 0, rate: 0, lo: 0, hi: 0 },
        meanAsk: null,
        _asks: [],
      });
    }
    const b = bins.get(k);
    b.observed.n += 1;
    if (yes) b.observed.k += 1;
    // implied YES price actually paid: the YES ask, or 1 − the NO ask
    if (ask != null) b._asks.push(side === 'YES' ? ask : 1 - ask);
  }
  const out = [...bins.values()].map(({ _asks, ...b }) => {
    const w = wilson(b.observed.k, b.observed.n);
    b.observed = { k: b.observed.k, n: b.observed.n, rate: w.rate, lo: w.lo, hi: w.hi };
    b.meanAsk = _asks.length ? r6x(_asks.reduce((a, x) => a + x, 0) / _asks.length) : null;
    return b;
  });
  return out.sort((a, b) => a.binKey.localeCompare(b.binKey) || a.binsVersion.localeCompare(b.binsVersion));
}

// ---- record metrics (PR 4.5; audit DQ P1-7 b/c, PR P1-3) -------------------------------------------------------------
// Two panels, never mixed or summed (D31/D35/O4). Every figure is a COUNT, a RATE or a PER-SHARE MEAN in points of the
// $1 payout; no dollar amount is aggregated across rows.
//  - Guaranteed panel: hit rate = "paid ≥ promised" k/n with a Wilson score 95% interval (good coverage at small n and at
//    rates near 0/1, where the plain normal interval breaks; an edge SHOULD hit 100%, the worst case for Wald).
//  - Statistical panel: "alpha" = mean over scored signals of (outcome − price paid − fee) per share, where outcome is
//    paid/shares (1 or 0 for a calibration leg), price paid = cost/shares (the walked ask VWAP) and fee = fees/shares.
//    Each signal counts once (equal weight): share size is set by book depth, not conviction, and a share-weighted mean
//    would be a dollar-weighted aggregate. The same per-share mean is computed for edges (their locked margin).
//  - 95% CI on the mean: Student t-interval, mean ± t(0.975, n−1)·s/√n. Chosen over a bootstrap because it is exact
//    arithmetic (deterministic, hand-checkable, no RNG in a pure module), the per-share values are bounded in [−1, 1] so
//    the CLT applies quickly, and below MIN_N_TO_CALL we make no call at all — exactly where a t-interval on skewed 0/1
//    data (and a percentile bootstrap, which under-covers at small n) is least trustworthy.
//  - Verdict: "Too early to call (n = 36)" when n < MIN_N_TO_CALL or the CI spans 0.
//  - Calibration bins: observed YES rate (Wilson interval) against the MEAN ASK PAID in implied-YES terms (YES ask, or
//    1 − NO ask), before fees — not the bin's rate, which is the historical prior, not what the signal actually paid.
//  - Deferred: re-scoring each signal at the books +5 min / +1 h after open (DQ P1-7 a) needs a book archive.

/** z for a two-sided 95% interval. */
export const Z95 = 1.959963984540054;
/** Below this many scored signals a panel never makes a call (the t-interval/CLT is not trusted below it). */
export const MIN_N_TO_CALL = 30;
const r6x = (x) => Math.round(x * 1e6) / 1e6;

/**
 * Wilson score interval for k successes in n trials. null when n is 0.
 * @param {number} k @param {number} n @param {number} [z]
 * @returns {{k:number, n:number, rate:number, lo:number, hi:number} | null}
 */
export function wilson(k, n, z = Z95) {
  if (!(n > 0) || !(k >= 0) || k > n) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { k, n, rate: r6x(p), lo: r6x(Math.max(0, center - half)), hi: r6x(Math.min(1, center + half)) };
}

// t(0.975, df) for df 1..30 (checked against a numerical inversion of the Student t CDF to 9 d.p.).
const T975 = [NaN, 12.706204736, 4.30265273, 3.182446305, 2.776445105, 2.570581836, 2.446911851, 2.364624252,
  2.306004135, 2.262157163, 2.228138852, 2.20098516, 2.17881283, 2.160368656, 2.144786688, 2.131449546, 2.119905299,
  2.109815578, 2.10092204, 2.093024054, 2.085963447, 2.079613845, 2.073873068, 2.06865761, 2.063898562, 2.059538553,
  2.055529439, 2.051830516, 2.048407142, 2.045229642, 2.042272456];

/** Two-sided 95% Student t quantile t(0.975, df): table to df 30, Cornish–Fisher expansion above (error < 1e-6). */
export function t975(df) {
  if (!(df >= 1)) return NaN;
  const d = Math.floor(df);
  if (d <= 30) return T975[d];
  const z = Z95;
  const z3 = z ** 3, z5 = z ** 5, z7 = z ** 7, z9 = z ** 9;
  const g1 = (z3 + z) / 4;
  const g2 = (5 * z5 + 16 * z3 + 3 * z) / 96;
  const g3 = (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / 384;
  const g4 = (79 * z9 + 776 * z7 + 1482 * z5 - 1920 * z3 - 945 * z) / 92160;
  return z + g1 / d + g2 / d ** 2 + g3 / d ** 3 + g4 / d ** 4;
}

/**
 * Mean with a 95% t-interval. lo/hi/sd null below 2 values. null for no values.
 * @param {number[]} xs
 * @returns {{n:number, mean:number, sd:number|null, lo:number|null, hi:number|null} | null}
 */
export function meanCI(xs) {
  const n = xs.length;
  if (!n) return null;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { n, mean: r6x(mean), sd: null, lo: null, hi: null };
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1));
  const half = (t975(n - 1) * sd) / Math.sqrt(n);
  return { n, mean: r6x(mean), sd: r6x(sd), lo: r6x(mean - half), hi: r6x(mean + half) };
}

/** Per-share (outcome − price paid − fee) of one score row: (paid − cost − fees) / shares, or null. */
export function alphaPerShare(r) {
  const vals = [r.shares, r.paid, r.cost, r.fees].map(numOrNull);
  if (vals.some((v) => v == null)) return null;
  const [shares, paid, cost, fees] = vals;
  return shares > 0 ? (paid - cost - fees) / shares : null;
}

/** "Too early to call (n = 36)" unless n ≥ MIN_N_TO_CALL and the CI excludes 0. null when nothing is scored. */
export function verdict(alpha, n) {
  if (!(n > 0)) return null;
  if (n < MIN_N_TO_CALL || !alpha || alpha.lo == null || alpha.hi == null || (alpha.lo <= 0 && alpha.hi >= 0)) {
    return { call: 'too_early', text: `Too early to call (n = ${n})` };
  }
  return alpha.lo > 0
    ? { call: 'ahead', text: `Ahead of the price paid (n = ${n})` }
    : { call: 'behind', text: `Behind the price paid (n = ${n})` };
}

const strip = ({ _id, ...rest }) => rest;

/**
 * @param {{scores: object[], logs?: {kind:string, signalId:string, events:{seq:number, kind:string, payload:object}[], anchorSeq:number|null}[],
 *   displays?: Map<number, object>|null, counts?: ReturnType<typeof import('./record-display.mjs').recordCounts>|null,
 *   nowMs?: number, tableMissing?: boolean}} input
 *   Display read: `displays` (score id -> display row) + `counts` (record_counts()); score rows need no legs. Old read:
 *   `logs` (and score rows with legs). tableMissing = signal_scores does not exist (migration 0021 not applied): the page
 *   says so instead of "Collecting".
 */
export function buildTrackRecord({ scores = [], logs = [], displays = null, counts = null, tableMissing = false } = {}) {
  const { tails } = chainTails(scores);
  const rawLive = [...tails.values()];
  const fromDisplay = counts != null;
  const logByKey = fromDisplay ? new Map() : new Map(logs.map((l) => [logKey(l.kind, l.signalId), l]));
  const logInfo = fromDisplay ? [] : logs.map((l) => ({ kind: l.kind, signalId: l.signalId, counted: qualifyingEvent(l.events) != null }));
  const countedKeys = fromDisplay ? new Set(counts.countedAnchorKeys)
    : new Set(logInfo.filter((l) => l.counted).map((l) => logKey(l.kind, l.signalId)));
  const viewOf = fromDisplay
    ? (r) => { const d = displays?.get(Number(r.id)); return d ? viewFromDisplay(r.kind, d) : NO_VIEW; }
    : (r) => viewFromLog(r, logByKey.get(logKey(r.kind, r.signal_id)));

  const qualifiedLive = rawLive.filter((r) => r.basis === 'qualified');
  // an anchor row whose signal later qualified is history, not "not counted"
  const anchorLive = rawLive.filter((r) => r.basis === 'anchor' && !countedKeys.has(logKey(r.kind, r.signal_id)));
  const missingDisplay = fromDisplay ? [...qualifiedLive, ...anchorLive].filter((r) => viewOf(r) === NO_VIEW).length : 0;
  const qualified = qualifiedLive.map((r) => tableRow(r, viewOf(r)));
  const anchors = anchorLive.map((r) => tableRow(r, viewOf(r)));

  let lastScoredAt = null;
  for (const r of scores) {
    if (r.scored_at && (lastScoredAt == null || Date.parse(r.scored_at) > Date.parse(lastScoredAt))) lastScoredAt = r.scored_at;
  }

  return {
    guaranteed: card('edge', qualified, logInfo, fromDisplay ? counts.edgeOpen : undefined),
    statistical: card('calibration', qualified, logInfo, fromDisplay ? counts.calibrationOpen : undefined),
    binsHeld: binsHeld(rawLive, viewOf),
    scored: qualified.sort(newestFirst).map(strip),
    notCounted: anchors.sort(newestFirst).map(strip),
    notCountedLogged: fromDisplay ? counts.notCountedLogged : logInfo.filter((l) => !l.counted).length,
    lastScoredAt,
    tableMissing: tableMissing === true,
    missingDisplay,
  };
}

/** One page of rows (1-based, clamped). */
export function pageSlice(rows, page, size = RECORD_PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(pages, Math.max(1, Math.floor(Number(page)) || 1));
  return { rows: rows.slice((p - 1) * size, p * size), page: p, pages };
}

/** Clamp a page query value the way pageSlice will (1-based integer), bounded so it can key a cache entry. */
export function pageParam(v) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 100_000) : 1;
}

// ---- rows table filters (PR 5.7): state in the URL (?kind=&status=&p=), applied to the FULL row lists before paging --
/** kind filter values; 'guaranteed' = edge rows, 'statistical' = calibration rows. */
export const RECORD_KINDS = Object.freeze(['all', 'guaranteed', 'statistical']);
/** status filter values: 'counted' = every counted row (scored, void and excluded); 'not-counted' = the hypothetical
 *  anchor rows (signals that were not tradable ≥ $1 when published). */
export const RECORD_STATUSES = Object.freeze(['counted', 'scored', 'void', 'excluded', 'not-counted']);
const KIND_OF = { guaranteed: 'edge', statistical: 'calibration' };

/** A kind query value, or 'all'. */
export function kindParam(v) {
  return RECORD_KINDS.includes(v) ? v : 'all';
}
/** A status query value, or 'counted'. */
export function statusParam(v) {
  return RECORD_STATUSES.includes(v) ? v : 'counted';
}

/** The rows a filter selects (newest first, as the model holds them). */
export function filterRows(v, filter) {
  const kind = kindParam(filter?.kind);
  const status = statusParam(filter?.status);
  const base = status === 'not-counted' ? v.notCounted : v.scored;
  return base.filter((r) => (kind === 'all' || r.kind === KIND_OF[kind]) && (status === 'counted' || status === 'not-counted' || r.status === status));
}

// ---- the 7-day card (audit PR P1-3: "what we flagged, what paid") ----------------------------------------------------
// Counts only, per kind, never a dollar total (D31/D35/O4). The window is the 7 days up to when the data was read
// (asOf), by each counted signal's resolution time (latest leg closedTime, else scored_at). The record stores no
// "first counted at" time for a signal that is still open, so the card counts the signals that SETTLED in the week:
//   flagged  = counted rows that resolved in the window (scored + void + excluded);
//   settled  = those with a clean 1/0 outcome (status 'scored');
//   hits     = paid ≥ promised (guaranteed) / won (statistical), out of settled;
//   verdict  = the panels' verdict() on the window's settled rows ("Too early to call (n = 4)" below MIN_N_TO_CALL).
export const WEEK_DAYS = 7;
const WEEK_MS = WEEK_DAYS * 86_400_000;

/** The 7-day card for one kind. @param {Array<object>} rows table rows (all kinds) @param {'edge'|'calibration'} kind */
function weekOf(rows, kind) {
  const mine = rows.filter((r) => r.kind === kind);
  const settled = mine.filter((r) => r.status === 'scored');
  const hits = settled.filter((r) => isHit(r, kind)).length;
  const alpha = meanCI(settled.map(alphaPerShare).filter((x) => x != null));
  return { flagged: mine.length, settled: settled.length, hits, void: mine.filter((r) => r.status === 'void').length,
    excluded: mine.filter((r) => r.status === 'excluded').length, verdict: verdict(alpha, settled.length) };
}

/**
 * The last 7 days up to `asOf` (exclusive start, inclusive end), from the counted rows (v.scored, newest first).
 * @param {Array<object>} rows @param {string} asOf ISO
 * @returns {{ from: string, to: string, guaranteed: ReturnType<typeof weekOf>, statistical: ReturnType<typeof weekOf> } | null}
 *   null when asOf is not a time (no window to speak of)
 */
export function weekSummary(rows, asOf) {
  const to = Date.parse(asOf ?? '');
  if (!Number.isFinite(to)) return null;
  const from = to - WEEK_MS;
  const inWeek = (rows ?? []).filter((r) => {
    const t = Date.parse(r.resolvedAt ?? '');
    return Number.isFinite(t) && t > from && t <= to;
  });
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), guaranteed: weekOf(inWeek, 'edge'), statistical: weekOf(inWeek, 'calibration') };
}

/**
 * The page's model for one (p, filter): the cards (with their monthly counts), bins and counts plus ONE page of the
 * filtered rows (so the cached entry stays far below Next's 2 MB data-cache item limit however long the record grows).
 * Pure. A non-object filter means the default (every counted row).
 * @param {ReturnType<typeof buildTrackRecord>} v @param {unknown} p
 * @param {{kind?: unknown, status?: unknown} | unknown} filter
 * @param {{asOf: string, source: 'display'|'events'}} meta asOf = when the data was read (ISO)
 */
export function trackRecordPage(v, p, filter, { asOf, source }) {
  const { scored, notCounted, ...rest } = v;
  const f = filter && typeof filter === 'object' ? filter : {};
  const kind = kindParam(f.kind);
  const status = statusParam(f.status);
  const rows = filterRows(v, { kind, status });
  return {
    ...rest,
    week: weekSummary(scored, asOf),
    scoredTotal: scored.length,
    notCountedTotal: notCounted.length,
    table: { kind, status, total: rows.length, ...pageSlice(rows, p) },
    asOf,
    source,
  };
}

// ---- the public view (plan 6.1, ruling R1; behind flags.publicTrackRecord, owner item O5) ----------------------------
// Signed-out visitors see SETTLED rows and the aggregates only: no open-signal counts (an open signal is a live trade
// idea), no hypothetical "not counted" rows, and no links into the gated edge and calibration pages.
/** The status filters a public visitor may use ('not-counted' is members only). */
export const PUBLIC_RECORD_STATUSES = Object.freeze(RECORD_STATUSES.filter((s) => s !== 'not-counted'));

/** A status query value a public visitor may use, or 'counted'. */
export function publicStatusParam(v) {
  return PUBLIC_RECORD_STATUSES.includes(v) ? v : 'counted';
}

/**
 * The public view of one cached page model: open counts removed (null), the hypothetical list's totals zeroed, row
 * links dropped (they lead into gated pages). Pure. Throws on a 'not-counted' page: the caller must read the public
 * page with publicStatusParam, so a hypothetical row can never reach a signed-out visitor.
 * @param {ReturnType<typeof trackRecordPage>} page
 */
export function publicTrackRecordPage(page) {
  if (page.table.status === 'not-counted') throw new Error('publicTrackRecordPage: the not-counted rows are members only');
  const card = (c) => ({ ...c, open: null });
  return {
    ...page,
    public: true,
    guaranteed: card(page.guaranteed),
    statistical: card(page.statistical),
    notCountedTotal: 0,
    notCountedLogged: 0,
    table: { ...page.table, rows: page.table.rows.map((r) => ({ ...r, href: null })) },
  };
}

/** "HH:MM UTC" of an ISO time, or null. */
export function asOfUtc(iso) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return null;
  return `${new Date(t).toISOString().slice(11, 16)} UTC`;
}
