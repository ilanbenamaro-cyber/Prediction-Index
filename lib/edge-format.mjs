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
 * Page status: closed (neutral) > stale (neutral) > tradable (up, the only green) > untradable (warn).
 * @param {{computedAt: string, tradable: boolean, reason: string | null}} edge
 * @param {{current: boolean, nowMs?: number}} opts
 * @returns {{text: string, tone: 'up' | 'neutral' | 'warn'}}
 */
export function edgeStatus(edge, { current, nowMs = Date.now() }) {
  if (!current) return { text: 'closed (no longer current)', tone: 'neutral' };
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

/** Demo tamper: bump the first digit of the first level's size in the canonical books string. */
export function tamperCanonical(canonical) {
  const out = canonical.replace(/("size":)(\d)/, (_m, a, d) => `${a}${(Number(d) + 1) % 10}`);
  return out;
}
