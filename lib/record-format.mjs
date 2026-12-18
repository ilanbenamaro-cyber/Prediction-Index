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
import { chainTails } from './record-store.mjs';
import { qualifyingEvent } from '../core/record/score.js';
import { legsResolvedAt, viewFromDisplay } from './record-display.mjs';

export const RECORD_PAGE_SIZE = 50;
/** Page copy (spec §6). No date dependency (F2): the flip/$1 logging change (O3, R10) is described, not dated. */
export const RECORD_SUB_LEAD = 'Every signal we published as tradable (≥ $1), scored at its first qualifying quote.';
export const NOT_COUNTED_NOTE = 'Signals whose tradable flip or $1 crossing happened before this logging change went live left no event and are listed here.';
export const TABLE_MISSING_NOTE = 'Record table not set up yet (migration 0021).';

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
    verifyTitle: sha ? `resolution sha256 ${sha} · qualifying quote books sha256 ${books ?? 'not logged'}` : null,
    _id: Number(r.id),
  };
}

const newestFirst = (a, b) => (Date.parse(b.resolvedAt ?? '') || 0) - (Date.parse(a.resolvedAt ?? '') || 0)
  || (Date.parse(b.scoredAt ?? '') || 0) - (Date.parse(a.scoredAt ?? '') || 0)
  || b._id - a._id;

function card(kind, rows, logs, openCount) {
  const mine = rows.filter((r) => r.kind === kind);
  const scored = mine.filter((r) => r.status === 'scored');
  const hit = scored.filter((r) => (kind === 'edge' ? r.promisedMet === true : r.won === true)).length;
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
  };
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
    const k = `${payload.binsVersion}|${payload.binKey}`;
    if (!bins.has(k)) {
      bins.set(k, {
        binsVersion: payload.binsVersion, binKey: payload.binKey,
        predicted: { rate: numOrNull(payload.bin.rate), lo: numOrNull(payload.bin.lo), hi: numOrNull(payload.bin.hi) },
        observed: { k: 0, n: 0, rate: 0 },
      });
    }
    const b = bins.get(k);
    b.observed.n += 1;
    if (yes) b.observed.k += 1;
  }
  const out = [...bins.values()];
  for (const b of out) b.observed.rate = Math.round((b.observed.k / b.observed.n) * 1e6) / 1e6;
  return out.sort((a, b) => a.binKey.localeCompare(b.binKey) || a.binsVersion.localeCompare(b.binsVersion));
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

/**
 * The page's model for one (p, np): the cards, bins and counts plus ONE page of each table (so the cached entry stays
 * far below Next's 2 MB data-cache item limit however long the record grows). Pure.
 * @param {ReturnType<typeof buildTrackRecord>} v @param {unknown} p @param {unknown} np
 * @param {{asOf: string, source: 'display'|'events'}} meta asOf = when the data was read (ISO)
 */
export function trackRecordPage(v, p, np, { asOf, source }) {
  const { scored, notCounted, ...rest } = v;
  return {
    ...rest,
    scoredTotal: scored.length,
    scored: pageSlice(scored, p),
    notCountedTotal: notCounted.length,
    notCounted: pageSlice(notCounted, np),
    asOf,
    source,
  };
}

/** "HH:MM UTC" of an ISO time, or null. */
export function asOfUtc(iso) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return null;
  return `${new Date(t).toISOString().slice(11, 16)} UTC`;
}
