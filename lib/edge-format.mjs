// lib/edge-format.mjs — PURE, client-safe helpers for the edge detail page (maths line, book-level
// rows, timestamps, history rows, fixed risk note). No env, no I/O. Reuses the screener formatters
// (fmtCents/fmtPct/fmtDays) rather than duplicating them. Server read: lib/edge-read.mjs.

import { isStale } from './screener-format.mjs';

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const r2 = (v) => Math.round(v * 100) / 100;

export const RESOLUTION_RISK_NOTE =
  'Resolution risk: the payout is only guaranteed if every leg resolves as its wording implies. UMA disputes ' +
  'or ambiguous market wording can break the guarantee. A same-rules guard was applied when the legs ' +
  'were grouped, but it is a heuristic: read each market\'s resolution rules before trading.';

const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
function money(v, dp) {
  const neg = v < 0 && Number(Math.abs(v).toFixed(dp)) !== 0;
  const [i, f] = Math.abs(v).toFixed(dp).split('.');
  return `${neg ? '−' : ''}$${group(i)}${f ? `.${f}` : ''}`;
}
export const fmtUsd2 = (v) => money(v, 2);
export const fmtUsd4 = (v) => money(v, 4);
export const fmtShares = (v) => (Number.isInteger(v) ? String(v) : String(r2(v)));

/**
 * payout − cost − fees = net, per share and total (fees = payout − cost − net; float dust → 0).
 * When reason is 'fee_unknown' the stored net EXCLUDES fees: never show a $0 fee, say so instead.
 */
export function mathsLine(edge) {
  const feesUnknown = edge.reason === 'fee_unknown';
  const s = edge.shares;
  const perShare = {
    payout: edge.payout, cost: edge.perShareCost,
    fees: feesUnknown ? null : Math.max(0, r6(edge.payout - edge.perShareCost - edge.netPerShare)), net: edge.netPerShare,
  };
  const total = {
    payout: r6(edge.payout * s), cost: r6(edge.perShareCost * s),
    fees: feesUnknown ? null : r6(Math.max(0, edge.payout * s - edge.perShareCost * s - edge.net)), net: edge.net,
  };
  const line = (o, f) => `${f(o.payout)} − ${f(o.cost)} − ${o.fees == null ? 'fees unknown (not included)' : f(o.fees)} = ${f(o.net)}`;
  return {
    perShare, total, feesUnknown,
    netLabel: feesUnknown ? 'net before fees (fees unknown)' : 'net',
    text: { perShare: line(perShare, fmtUsd4), total: line(total, fmtUsd2) },
  };
}

/** Generic status label: any reason string is rendered as-is, never switched on a fixed list. */
export function statusLabel(edge) {
  if (edge.reason) return `untradable: ${edge.reason}`;
  return edge.tradable ? 'tradable' : 'untradable';
}

/**
 * Page status: closed (neutral) > missing at last scan (neutral; close grace R2) > stale (neutral) > tradable (up, the
 * only green) > untradable (warn).
 * @param {{computedAt: string, tradable: boolean, reason: string | null}} edge
 * @param {{current: boolean, nowMs?: number, absentScans?: number}} opts
 * @returns {{text: string, tone: 'up' | 'neutral' | 'warn'}}
 */
export function edgeStatus(edge, { current, nowMs = Date.now(), absentScans = 0 }) {
  if (!current) return { text: 'closed (no longer current)', tone: 'neutral' };
  if (absentScans > 0) return { text: `missing at last scan — not tradable now (${absentScans} scan${absentScans === 1 ? '' : 's'})`, tone: 'neutral' };
  if (isStale(edge.computedAt, nowMs)) return { text: 'stale — not tradable now', tone: 'neutral' };
  if (edge.tradable === true && !edge.reason) return { text: 'tradable', tone: 'up' };
  return { text: statusLabel(edge), tone: 'warn' };
}

/** Fill summary under the touched-levels table (levels hold FULL book size, not the walked size). */
export const fillLine = (edge) =>
  `The trade fills ${fmtShares(edge.shares)} shares across these levels; per-share cost ${fmtUsd4(edge.perShareCost)}`;

/** One leg's touched book levels: price and full displayed size (the hashed evidence). */
export const levelRows = (levels) => levels.map((l) => ({ price: l.price, size: l.size }));

export const legTitle = (leg) => `${leg.side} · ${leg.question}`;

export function fmtUtc(iso) {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? `${new Date(t).toISOString().replace('T', ' ').slice(0, 19)} UTC` : '—';
}

/** edge_events rows → display rows, newest first. */
export function historyRows(events) {
  return [...events].sort((a, b) => b.seq - a.seq).map((e) => ({
    seq: e.seq, kind: e.kind, at: fmtUtc(e.at),
    netPerShare: e.edge?.netPerShare ?? null,
    feesUnknown: e.edge?.reason === 'fee_unknown',
    sizeUsd: e.edge ? r6(e.edge.shares * e.edge.perShareCost) : null,
  }));
}

/** 13 → "13 min", 310 → "5h 10m", 7250 → "5d 0h". */
export function fmtMinutes(m) {
  if (m == null || !Number.isFinite(m)) return '—';
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

/** Events the drawer / detail / calibration readers fetch; one more is read to know whether older ones exist. */
export const HISTORY_LIMIT = 200;
export const OLDER_OMITTED_TEXT = 'older events omitted';
/** Shown wherever the event log / spell history is: sizes in the log are not minute-accurate (resize cooldown, close
 *  grace). Matches lib/edges-diff.mjs RESIZE_COOLDOWN_MS (60 min) and CLOSE_GRACE (2 scans). */
export const LOG_CADENCE_NOTE = 'Size updates are logged at most hourly; a change in whether a signal counts is logged at once, and a gap of up to 2 scans does not close it.';
/** Newest-first events limited to HISTORY_LIMIT, with olderOmitted when more exist (readers fetch one extra row). */
export function capEvents(rows) {
  const all = rows ?? [];
  return { events: all.slice(0, HISTORY_LIMIT), olderOmitted: all.length > HISTORY_LIMIT };
}
/** "· 2 gaps" for a spell (gaps > 0 only). */
export const gapsText = (gaps) => (gaps > 0 ? `${gaps} gap${gaps === 1 ? '' : 's'} (missing ≤ 2 scans)` : null);

/** Spells separated by less than this are one spell ("reopened"): a minute-scan edge flickers open/closed. */
export const SPELL_MERGE_MS = 10 * 60_000;

/**
 * The event log collapsed into SPELLS (periods the edge was open), newest first. Spells separated by a gap
 * shorter than SPELL_MERGE_MS merge, counted as `reopens`. Each spell carries the from/to time (to = null while
 * still open), its net/sh and size ranges over every logged state, and how many size changes it had. A spell
 * whose opening is older than the fetched window starts at its first event and is flagged `truncated`.
 * The raw rows (historyRows) stay available for audit.
 * `openGaps` (the current row's gaps, close grace R2, migration 0028) is set on the still-open spell: returns within
 * the grace are not logged, so only the open spell knows its count; closed spells carry gaps = null (not recorded).
 */
export function historySpells(events, { openGaps = 0 } = {}) {
  const evs = [...events].sort((a, b) => a.seq - b.seq);
  const raw = [];
  let cur = null;
  const add = (s, e) => {
    s.events++;
    if (e.edge) {
      const n = e.edge.netPerShare, z = r6(e.edge.shares * e.edge.perShareCost);
      if (Number.isFinite(n)) { s.netMin = Math.min(s.netMin, n); s.netMax = Math.max(s.netMax, n); }
      if (Number.isFinite(z)) { s.sizeMin = Math.min(s.sizeMin, z); s.sizeMax = Math.max(s.sizeMax, z); }
      if (e.edge.reason === 'fee_unknown') s.feesUnknown = true;
    }
  };
  const start = (e, truncated) => ({
    fromMs: Date.parse(e.at), toMs: null, reopens: 0, resizes: 0, events: 0, truncated,
    netMin: Infinity, netMax: -Infinity, sizeMin: Infinity, sizeMax: -Infinity, feesUnknown: false,
  });
  for (const e of evs) {
    if (e.kind === 'opened') {
      if (cur) raw.push(cur); // an opened without a closed (crashed scan): close the old spell at the new open
      cur = start(e, false);
      add(cur, e);
    } else {
      if (!cur) cur = start(e, true);
      if (e.kind === 'resized') cur.resizes++;
      add(cur, e);
      if (e.kind === 'closed') { cur.toMs = Date.parse(e.at); raw.push(cur); cur = null; }
    }
  }
  if (cur) raw.push(cur);
  const merged = [];
  for (const s of raw) {
    const last = merged[merged.length - 1];
    if (last && last.toMs != null && s.fromMs - last.toMs < SPELL_MERGE_MS && !s.truncated) {
      last.toMs = s.toMs;
      last.reopens++;
      last.resizes += s.resizes;
      last.events += s.events;
      last.netMin = Math.min(last.netMin, s.netMin); last.netMax = Math.max(last.netMax, s.netMax);
      last.sizeMin = Math.min(last.sizeMin, s.sizeMin); last.sizeMax = Math.max(last.sizeMax, s.sizeMax);
      last.feesUnknown = last.feesUnknown || s.feesUnknown;
    } else merged.push({ ...s });
  }
  const fin = (v) => (Number.isFinite(v) ? v : null);
  return merged.reverse().map((s) => ({
    from: fmtUtc(new Date(s.fromMs).toISOString()), to: s.toMs == null ? null : fmtUtc(new Date(s.toMs).toISOString()),
    open: s.toMs == null, minutes: s.toMs == null ? null : Math.max(0, Math.round((s.toMs - s.fromMs) / 60_000)),
    reopens: s.reopens, resizes: s.resizes, events: s.events, truncated: s.truncated, feesUnknown: s.feesUnknown,
    gaps: s.toMs == null ? (Number.isInteger(openGaps) && openGaps > 0 ? openGaps : 0) : null,
    netMin: fin(s.netMin), netMax: fin(s.netMax), sizeMin: fin(s.sizeMin), sizeMax: fin(s.sizeMax),
  }));
}

/** Demo tamper: bump the first digit of the first level's size in the canonical books string. */
export function tamperCanonical(canonical) {
  const out = canonical.replace(/("size":)(\d)/, (_m, a, d) => `${a}${(Number(d) + 1) % 10}`);
  return out;
}
