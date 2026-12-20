// lib/detail-view.mjs — PURE, client-safe view models for the edge and calibration detail pages and the drawer that
// renders the same EdgeDetail in compact mode (PR 5.6, plan 10.6; audit VX P1-5, CQ P2-5). No env, no I/O.
//
// Rule (PR 3.6, CQ P2-9): TSX only maps booleans and strings computed here; numbers and dates go through lib/fmt.mjs.
// Every value comes from a stored field (D3): the hero, the ticket and the charts never compute a new money figure,
// they arrange the stored ones (net, netPerShare, shares × perShareCost, daysToResolution, annualized, the bins).
import { fmtCents, fmtDays, fmtDec, fmtNum, fmtRate, fmtShares, fmtUsd } from './fmt.mjs';
import { isStale, polymarketUrl } from './screener-format.mjs';
import { buyLines, feeModelLine, fmtBuyShares, fmtUsd2, heldNote, historySpells, mathsLine, whyLegsLine } from './edge-format.mjs';
import { aprText, lockText, lockedUntilOf } from './opportunities-format.mjs';
import { bandLabelFor, panelModel } from './calibration-format.mjs';

const DAY_MS = 86_400_000;
/** The spell timeline's window (plan 10.5: "7 days"). */
export const TIMELINE_DAYS = 7;

/* ── shared: the Trade button ─────────────────────────────────────────────────────────────────────────────────── */

/**
 * What the primary Trade button on a detail page gets: the Polymarket link, whether the quote is tradable now, and
 * whether it is stale (D28: stale is never tradable). The button itself is lib/live-quote.mjs quoteButton, so the
 * kind colour shows only for a fresh, tradable quote and the LiveQuote island downgrades it as the quote ages.
 * @param {{ href: string | null, kind: 'guaranteed' | 'statistical', computedAt: string | null, tradable: boolean,
 *   current: boolean, absentScans?: number, legs?: number }} a
 * @param {number} nowMs
 */
export function tradeModel({ href, kind, computedAt, tradable, current, absentScans = 0, legs = 1 }, nowMs) {
  const stale = current === true && isStale(computedAt, nowMs);
  return {
    href: href ?? null,
    kind,
    computedAt: computedAt ?? null,
    legs,
    stale,
    tradable: current === true && tradable === true && absentScans === 0 && !stale,
  };
}

/* ── edge page ────────────────────────────────────────────────────────────────────────────────────────────────── */

/** The edge's Trade button: the event page on Polymarket, every leg bought there. */
export function edgeTrade(edge, { current, nowMs, absentScans = 0 }) {
  return tradeModel(
    {
      href: polymarketUrl(edge.eventSlug),
      kind: 'guaranteed',
      computedAt: edge.computedAt,
      tradable: edge.tradable === true && !edge.reason,
      current,
      absentScans,
      legs: edge.legs?.length ?? 1,
    },
    nowMs,
  );
}

/**
 * The hero: the stored net in big type ("+$3.23 locked"), then per share, size, days and annualized, each with its
 * label. When fees are unknown the stored net excludes them, so it says "before fees" instead of "locked".
 * @returns {{ value: string, note: string, stats: { key: string, value: string, label: string }[] }}
 */
export function edgeHero(edge) {
  const m = mathsLine(edge);
  return {
    value: fmtUsd(edge.net, { sign: true, floor: true }),
    note: m.feesUnknown ? 'before fees (fees unknown)' : 'locked in',
    stats: [
      { key: 'per-share', value: `${fmtCents(edge.netPerShare)}`, label: 'per share' },
      { key: 'size', value: fmtUsd(edge.shares * edge.perShareCost, { floor: true }), label: `size · ${fmtNum(edge.shares)} sh` },
      { key: 'days', value: `${fmtDays(edge.daysToResolution)}d`, label: 'to resolution' },
      { key: 'annualized', value: aprText(edge.annualized), label: 'annualized' },
    ],
  };
}

/**
 * The legs as a numbered list: side, question, the top walked ask and the Polymarket link of that market (null for
 * edges recorded before slugs were stored: the page then shows the market id), and the leg's UMA flag (PR 6.4).
 */
export function legRows(edge) {
  return (edge.legs ?? []).map((l, i) => {
    const levels = edge.booksUsed?.[i] ?? [];
    const best = levels.length ? Math.min(...levels.map((x) => Number(x.price))) : null;
    return {
      key: l.token ?? String(i),
      n: i + 1,
      side: l.side,
      question: l.question,
      marketId: l.marketId,
      ask: best == null ? '—' : fmtDec(best, 3),
      href: l.slug ? polymarketUrl(edge.eventSlug, l.slug) : null,
      ...(l.resolution === 'proposed' || l.resolution === 'disputed' ? { resolution: l.resolution } : {}), // PR 6.4
    };
  });
}

/**
 * The spell timeline for the last TIMELINE_DAYS before `nowMs`: every logged spell as { openedAt, closedAt, netPerShare,
 * gaps } (height = the last logged net per share; gaps = scans the open spell missed inside the close grace, PR 2.1,
 * which do not close it). Spells without a logged net (no edge snapshot) are left out and counted in `unplotted`.
 * @returns {{ from: string, to: string, unplotted: number,
 *   spells: { openedAt: string, closedAt: string | null, netPerShare: number, gaps: number | null }[] }}
 */
export function timelineModel(events, { nowMs, openGaps = 0, days = TIMELINE_DAYS }) {
  const to = new Date(nowMs).toISOString();
  const from = new Date(nowMs - days * DAY_MS).toISOString();
  const all = historySpells(events ?? [], { openGaps });
  const spells = all
    .filter((s) => s.netLast != null)
    .map((s) => ({ openedAt: s.fromAt, closedAt: s.toAt, netPerShare: s.netLast, gaps: s.gaps }))
    .reverse(); // oldest first
  return { from, to, spells, unplotted: all.length - spells.length };
}

/* ── the trade ticket (both kinds) ────────────────────────────────────────────────────────────────────────────── */

const maxPrice = (levels) => (Array.isArray(levels) && levels.length ? Math.max(...levels.map((l) => Number(l.price))) : null);

/**
 * The ticket for an edge or a calibration signal (plan 10.4 TradeTicket): numbered orders with limit prices, the held
 * note, capital, lock-up, worst case and the fee line. Orders come from buyLines (PR 4.2 top-up rows); a row priced
 * before that rule gets one order per leg at the stored size and the deepest walked ask.
 * Min order: the stored minOrderShares (core: the largest of the legs' book minimums for an edge, the side's book
 * minimum for a signal; per-leg values are not stored). `untradable` explains the 'below_min_order' reason with it.
 * @returns {{ kind: 'guaranteed'|'statistical', orders: string[], held: string|null, capital: string, lockup: string,
 *   worst: string, fee: string|null, minOrder: string|null, untradable: string|null, why: string|null }}
 * `why` (PR P1-7): the guarantee in one sentence, edges only (lib/edge-format.mjs whyLegsLine); null when unsure.
 */
export function ticketModel(item) {
  const g = Array.isArray(item?.legs);
  const lines = buyLines(item);
  const order = (side, label, levels) => {
    const lim = maxPrice(levels);
    return `Buy ${fmtBuyShares(item.shares)} ${side}${label ? ` of ${label}` : ''}${lim == null ? '' : ` at ≤ ${fmtDec(lim, 3)}`}`;
  };
  const orders = lines
    ? lines.map((t) => t.text)
    : g
      ? item.legs.map((l, i) => order(l.side, l.question, item.booksUsed?.[i]))
      : [order(item.side, null, item.booksUsed?.[0])];
  const capitalUsd = item.shares * item.perShareCost;
  const capital = fmtUsd2(capitalUsd);
  const feesUnknown = item.reason === 'fee_unknown';
  let lockup, worst;
  if (g) {
    lockup = lockText(lockedUntilOf(item)) ?? (item.daysToResolution == null ? '—' : `${fmtDays(item.daysToResolution)} days to resolution`);
    worst = feesUnknown
      ? `${fmtUsd2(item.net)} before fees; fees unknown, so not guaranteed`
      : `${fmtUsd(item.net, { digits: 2, sign: true })} net if every leg resolves as worded`;
  } else {
    lockup = item.daysToEnd == null ? '—' : `${fmtDays(item.daysToEnd)} days to the end date`;
    worst = `−${capital} if it resolves ${item.side === 'NO' ? 'YES' : 'NO'}`;
  }
  const fl = feeModelLine(item);
  const min = typeof item.minOrderShares === 'number' && Number.isFinite(item.minOrderShares) ? item.minOrderShares : null;
  const minOrder = min == null ? null : `${fmtShares(min)} shares${g ? ' (the largest leg minimum)' : ''}`;
  const untradable =
    item.reason === 'below_min_order'
      ? `Untradable: ${fmtShares(item.shares)} shares is below the ${min == null ? 'order book’s' : `${fmtShares(min)}-share`} minimum order`
      : null;
  return {
    kind: g ? 'guaranteed' : 'statistical',
    orders,
    held: g ? heldNote(item) : null,
    capital,
    lockup,
    worst,
    fee: fl ? fl.line : feesUnknown ? 'fees unknown: not included in the net' : null,
    minOrder,
    untradable,
    why: g ? whyLegsLine(item) : null,
  };
}

/* ── calibration page ─────────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Which side the page is about: the side on the list now; else the side whose ask sits outside a live bin's interval in
 * its favour (an ask below the side's interval); else the first side with a live bin; else null.
 */
export function calFocus(d) {
  const sig = d.current?.[0] ?? null;
  const rows = (d.sides ?? []).map((s) => ({ s, pm: panelModel({ bin: s.bin, side: s.side, ask: s.ask }) }));
  const pick =
    (sig && rows.find((r) => r.s.side === sig.side)) ??
    rows.find((r) => r.pm.status === 'live' && r.pm.position === 'below_interval') ??
    rows.find((r) => r.pm.status === 'live') ??
    null;
  if (!pick) return null;
  return { side: pick.s.side, row: pick.s, pm: pick.pm, signal: sig && sig.side === pick.s.side ? sig : null };
}

/**
 * The hero sentence: "Resolved NO 97.0% vs you pay 91.3%" for the focus side's live bin (the side's view, D16: only a
 * live bin has a rate), with its interval and n. The price paid is the signal's stored ask when the side is on the
 * list, else the live ask fetched for display. null when no side has a live bin and an ask.
 */
export function calHero(d) {
  const f = calFocus(d);
  if (!f || f.pm.status !== 'live') return null;
  const ask = f.signal?.ask ?? f.row.ask;
  if (ask == null) return null;
  return {
    side: f.side,
    resolved: fmtRate(f.pm.rate),
    pay: fmtRate(ask),
    interval: `95% interval ${fmtRate(f.pm.lo)}–${fmtRate(f.pm.hi)} · ${fmtNum(f.pm.n)} resolved markets`,
    expected: f.signal ? `${fmtUsd(f.signal.evPerShare * f.signal.shares, { floor: true })} exp.` : null,
    perShare: f.signal ? `${fmtCents(f.signal.evPerShare)}/sh expected` : null,
  };
}

/**
 * The reliability diagram's data (plan 10.5): every LIVE stored bin of this market's category and horizon, in the
 * focus side's view: YES exactly as stored (price = the bin's stored meanPrice); NO mirrored the way sideView mirrors
 * a bin (price 1 − meanPrice, rate 1 − rate, interval [1 − hi, 1 − lo]), in price order. The ask is the price the side pays.
 * @param {{ curve: {band:number, status:string, n:number, rate:number|null, lo:number|null, hi:number|null, meanPrice:number|null}[],
 *   bands: number[] | null, side: 'YES'|'NO', ask: number | null }} a
 * @returns {{ bins: { label: string, price: number, rate: number, lo: number, hi: number, n: number }[], ask: number | null, askLabel: string }}
 */
export function reliabilityModel({ curve, bands, side, ask }) {
  const no = side === 'NO';
  const bins = (curve ?? [])
    .filter((b) => b.status === 'live' && [b.rate, b.lo, b.hi, b.meanPrice].every((v) => typeof v === 'number' && Number.isFinite(v)))
    .sort((a, b) => a.band - b.band)
    .map((b) => ({
      label: bandLabelFor(b.band, bands, side) ?? `band ${b.band}`,
      price: no ? 1 - b.meanPrice : b.meanPrice,
      rate: no ? 1 - b.rate : b.rate,
      lo: no ? 1 - b.hi : b.lo,
      hi: no ? 1 - b.lo : b.hi,
      n: b.n,
    }))
    .sort((a, b) => a.price - b.price); // the diagram's x order (NO reverses the band order)
  return { bins, ask: ask ?? null, askLabel: `You pay (${side})` };
}

/** The calibration page's Trade button: the market on Polymarket; tradable only for a fresh signal on the list. */
export function calTrade(d, nowMs) {
  const f = calFocus(d);
  const sig = f?.signal ?? null;
  return tradeModel(
    {
      href: polymarketUrl(d.eventSlug, d.market?.slug),
      kind: 'statistical',
      computedAt: sig?.computedAt ?? null,
      tradable: sig ? sig.tradable === true && !sig.reason && !sig.missingAtLastScan : false,
      current: sig != null,
    },
    nowMs,
  );
}
