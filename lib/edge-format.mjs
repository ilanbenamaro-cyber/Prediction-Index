// lib/edge-format.mjs — PURE, client-safe helpers for the edge detail page (maths line, book-level
// rows, timestamps, history rows, fixed risk note). No env, no I/O. Reuses the screener formatters
// (fmtCents/fmtPct/fmtDays) rather than duplicating them. Server read: lib/edge-read.mjs.
//
// Rule (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed (tones, wording, what shows);
// number and date primitives come from lib/fmt.mjs.

import { isStale, legLabels } from './screener-format.mjs';
import { fmtUsd, fmtShares, fmtDateTime, fmtNum, fmtDec } from './fmt.mjs';
export { fmtShares, fmtMinutes } from './fmt.mjs';

const r6 = (v) => Math.round(v * 1e6) / 1e6;

export const RESOLUTION_RISK_NOTE =
  'Resolution risk: the payout is only guaranteed if every leg resolves as its wording implies. UMA disputes ' +
  'or ambiguous market wording can break the guarantee. A same-rules guard was applied when the legs ' +
  'were grouped, but it is a heuristic: read each market\'s resolution rules before trading.';

/* ── why the legs can't all lose (PR P1-7) ────────────────────────────────────────────────────────────────────── */

const quoteLabel = (s) => {
  const t = String(s ?? '').trim().replace(/\?+$/, '').trim();
  return t ? `“${t}”` : null;
};

/** Per pair family: which leg is the stricter one (it can only say Yes if the other does) and the word for it. */
const PAIR_WHY = {
  threshold: (dir) => (dir === 'below' ? 'is the lower cap' : 'is the higher bar'),
  deadline: () => 'is the earlier deadline',
};

/**
 * The guarantee in one plain sentence, from the stored family and legs (core/edges/detect.js candidates):
 *   exclusive — NO on every outcome of a one-winner board, payout n − 1: at most one outcome can resolve Yes;
 *   threshold — YES on one bar, NO on a stricter one (higher for "above", lower for "below"): the stricter leg cannot
 *               resolve Yes while the looser one resolves No;
 *   deadline  — YES on the later deadline, NO on the earlier one: same argument with dates.
 * Pairs come from detect.js as [YES leg, NO leg]; anything else (unknown family, other sides or counts, a payout that
 * does not match the family) returns null, so the page shows nothing rather than a wrong reason. `direction` is not
 * stored on an edge, so the threshold wording reads it from the legs' text ("below"/"under" → caps, else bars).
 * @param {{ family?: string, legs?: Array<{ side: string, question?: string }>, payout?: number }} edge
 * @returns {string | null}
 */
export function whyLegsLine(edge) {
  if (!edge || !Array.isArray(edge.legs)) return null;
  const legs = edge.legs;
  if (legs.some((l) => typeof l?.question !== 'string' || !l.question.trim())) return null;
  const labels = legLabels(legs).map(quoteLabel);
  if (labels.some((l) => l == null)) return null;
  if (edge.family === 'exclusive') {
    const n = legs.length;
    if (n < 2 || legs.some((l) => l.side !== 'NO')) return null;
    if (edge.payout != null && edge.payout !== n - 1) return null;
    return `Only one of these ${fmtNum(n)} outcomes can resolve Yes, so at least ${fmtNum(n - 1)} of your ${fmtNum(n)} NO legs pay $1 each.`;
  }
  const word = PAIR_WHY[edge.family];
  if (!word || legs.length !== 2 || legs[0].side !== 'YES' || legs[1].side !== 'NO') return null;
  if (edge.payout != null && edge.payout !== 1) return null;
  const below = edge.family === 'threshold' && legs.every((l) => /\b(below|under|less than|at most|or less|or lower|lower than)\b/i.test(l.question));
  const [yes, no] = labels;
  return `${no} ${word(below ? 'below' : 'above')}: it can’t resolve Yes while ${yes} resolves No, so your two legs never both lose and one pays $1.`;
}

export const fmtUsd2 = (v) => fmtUsd(v, { digits: 2 });
export const fmtUsd4 = (v) => fmtUsd(v, { digits: 4 });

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

/** PR 4.2: rebates (taker rebate tiers in feeSchedule.rebateRate) only ever lower the cost; ignoring them is safe. */
export const REBATES_NOTE = 'rebates not counted (conservative)';

/** Shares to put on a ticket: rounded UP to 0.01 (rounding down could deliver less than the basket), grouped, trailing
 *  zeros dropped ("2,104", "201.14", "0.5"). fmtShares is not used: from 1,000 up it rounds to whole shares. */
export function fmtBuyShares(v) {
  const cents = Math.ceil(r6(v) * 100 - 1e-6);
  return fmtNum(cents / 100, { digits: cents % 100 === 0 ? 0 : cents % 10 === 0 ? 1 : 2 });
}

/**
 * PR 4.2 fee line for an edge or a calibration signal priced under feeModel 'worst_of_two_topup': the USDC fee on
 * the topped-up order (edge: netShareFee − netUsdcFee; signal: perShareFee × shares) and, for a fee taken in shares,
 * the extra shares bought to cover it (edge: Σ legShares − legs × shares; signal: buyShares − shares). null for rows
 * computed before the rule, or when a fee is unknown (no per-model values stored).
 * @returns {{usdc:number, extraShares:number, text:string, rebates:string, line:string} | null}
 */
export function feeModelLine(rec) {
  if (rec?.feeModel !== 'worst_of_two_topup') return null;
  let usdc, extraShares;
  if (typeof rec.netUsdcFee === 'number' && typeof rec.netShareFee === 'number' && Array.isArray(rec.legShares)) {
    usdc = rec.netShareFee - rec.netUsdcFee;
    extraShares = rec.legShares.reduce((s, x) => s + x - rec.shares, 0);
  } else if (typeof rec.evUsdcFee === 'number' && typeof rec.buyShares === 'number') {
    usdc = rec.perShareFee * rec.shares;
    extraShares = rec.buyShares - rec.shares;
  } else return null;
  usdc = Math.max(0, r6(usdc));
  extraShares = Math.max(0, r6(extraShares));
  const text = `fee: worst case of two models — USDC ${fmtUsd2(usdc)} / in shares: covered by ${fmtBuyShares(extraShares)} extra share${extraShares === 1 ? '' : 's'} bought`;
  return { usdc, extraShares, text, rebates: REBATES_NOTE, line: `${text} · ${REBATES_NOTE}` };
}

/**
 * PR 4.2 ticket lines (top-up sizing): per bought leg, "Buy 2,104 NO of B at ≤ 0.954 (incl. 2.1% extra for fees
 * taken in shares)". The limit is the deepest walked ask (booksUsed is the touched prefix, ascending). Edge legs use
 * legShares; a calibration signal uses buyShares and its one side. null for rows computed before the rule.
 * @returns {{text:string, shares:number, limit:number, extraPct:number}[] | null}
 */
export function buyLines(rec) {
  if (rec?.feeModel !== 'worst_of_two_topup') return null;
  const line = (n, side, label, levels, delivered) => {
    const limit = Math.max(...(levels ?? []).map((l) => Number(l.price)));
    const extraPct = Math.round((n / delivered - 1) * 1000) / 10;
    const of = label ? ` of ${label}` : '';
    const extra = extraPct > 0 ? ` (incl. ${fmtNum(extraPct, { digits: 1 })}% extra for fees taken in shares)` : '';
    return { text: `Buy ${fmtBuyShares(n)} ${side}${of} at ≤ ${fmtDec(limit, 3)}${extra}`, shares: n, limit, extraPct };
  };
  if (Array.isArray(rec.legShares) && Array.isArray(rec.legs)) {
    return rec.legs.map((l, i) => line(rec.legShares[i], l.side, l.question, rec.booksUsed?.[i], rec.shares));
  }
  if (typeof rec.buyShares === 'number') return [line(rec.buyShares, rec.side, null, rec.booksUsed?.[0], rec.shares)];
  return null;
}

/** PR 4.2: the note under the ticket lines (top-up rows only; null otherwise). */
export function heldNote(edge) {
  if (edge?.feeModel !== 'worst_of_two_topup') return null;
  return `each leg then holds at least ${fmtShares(edge.shares)} shares whichever way the fee is taken`;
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
  Array.isArray(edge.legShares)
    ? `The trade buys ${edge.legShares.map(fmtShares).join(' / ')} shares (legs in order) across these levels to hold ${fmtShares(edge.shares)} of each; cost per share held ${fmtUsd4(edge.perShareCost)}`
    : `The trade fills ${fmtShares(edge.shares)} shares across these levels; per-share cost ${fmtUsd4(edge.perShareCost)}`;

/** One leg's touched book levels: price and full displayed size (the hashed evidence). */
export const levelRows = (levels) => levels.map((l) => ({ price: l.price, size: l.size }));

export const legTitle = (leg) => `${leg.side} · ${leg.question}`;

/** The one date-time standard (lib/fmt.mjs): "Dec 17, 14:47 UTC"; bad input → "—". */
export const fmtUtc = (iso) => fmtDateTime(iso);

/** edge_events rows → display rows, newest first. */
export function historyRows(events) {
  return [...events].sort((a, b) => b.seq - a.seq).map((e) => ({
    seq: e.seq, kind: e.kind, at: fmtUtc(e.at),
    netPerShare: e.edge?.netPerShare ?? null,
    feesUnknown: e.edge?.reason === 'fee_unknown',
    sizeUsd: e.edge ? r6(e.edge.shares * e.edge.perShareCost) : null,
  }));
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
 * The raw rows (historyRows) stay available for audit. `fromAt` / `toAt` are the same instants as ISO strings and
 * `netLast` the last logged net per share (the spell timeline's bar height).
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
      if (Number.isFinite(n)) { s.netMin = Math.min(s.netMin, n); s.netMax = Math.max(s.netMax, n); s.netLast = n; }
      if (Number.isFinite(z)) { s.sizeMin = Math.min(s.sizeMin, z); s.sizeMax = Math.max(s.sizeMax, z); }
      if (e.edge.reason === 'fee_unknown') s.feesUnknown = true;
    }
  };
  const start = (e, truncated) => ({
    fromMs: Date.parse(e.at), toMs: null, reopens: 0, resizes: 0, events: 0, truncated,
    netMin: Infinity, netMax: -Infinity, netLast: null, sizeMin: Infinity, sizeMax: -Infinity, feesUnknown: false,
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
      if (s.netLast != null) last.netLast = s.netLast;
    } else merged.push({ ...s });
  }
  const fin = (v) => (Number.isFinite(v) ? v : null);
  return merged.reverse().map((s) => ({
    from: fmtUtc(new Date(s.fromMs).toISOString()), to: s.toMs == null ? null : fmtUtc(new Date(s.toMs).toISOString()),
    open: s.toMs == null, minutes: s.toMs == null ? null : Math.max(0, Math.round((s.toMs - s.fromMs) / 60_000)),
    reopens: s.reopens, resizes: s.resizes, events: s.events, truncated: s.truncated, feesUnknown: s.feesUnknown,
    gaps: s.toMs == null ? (Number.isInteger(openGaps) && openGaps > 0 ? openGaps : 0) : null,
    netMin: fin(s.netMin), netMax: fin(s.netMax), sizeMin: fin(s.sizeMin), sizeMax: fin(s.sizeMax),
    // PR 5.6 (SpellTimeline): the instants as ISO and the last logged net per share (the spell's latest state)
    fromAt: new Date(s.fromMs).toISOString(), toAt: s.toMs == null ? null : new Date(s.toMs).toISOString(), netLast: s.netLast,
  }));
}

/** Demo tamper: bump the first digit of the first level's size in the canonical books string. */
export function tamperCanonical(canonical) {
  const out = canonical.replace(/("size":)(\d)/, (_m, a, d) => `${a}${(Number(d) + 1) % 10}`);
  return out;
}

/** A net figure's colour on the edge page: the guaranteed kind's green only for a positive net on a current, fresh,
 *  tradable edge (status tone 'up'; ruling R3: the guaranteed value); red (a loss) for a non-positive net; neutral when
 *  fees are unknown (PR 3.6, CQ P2-9). */
export const netClass = (v, { feesUnknown, live }) => (feesUnknown ? '' : v > 0 ? (live ? 'tone-g' : '') : 'tone-r');
