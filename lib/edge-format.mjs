// lib/edge-format.mjs — PURE, client-safe helpers for the edge detail page (maths line, book-level
// rows, timestamps, history rows, fixed risk note). No env, no I/O. Reuses the screener formatters
// (fmtCents/fmtPct/fmtDays/fmtAge) rather than duplicating them. Server read: lib/edge-read.mjs.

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

/** payout − cost − fees = net, per share and total (fees = payout − cost − net; float dust → 0). */
export function mathsLine(edge) {
  const fees = Math.max(0, r6(edge.payout - edge.perShareCost - edge.netPerShare));
  const perShare = { payout: edge.payout, cost: edge.perShareCost, fees, net: edge.netPerShare };
  const s = edge.shares;
  const total = {
    payout: r6(edge.payout * s), cost: r6(edge.perShareCost * s),
    fees: r6(Math.max(0, edge.payout * s - edge.perShareCost * s - edge.net)), net: edge.net,
  };
  const line = (o, f) => `${f(o.payout)} − ${f(o.cost)} − ${f(o.fees)} = ${f(o.net)}`;
  return { perShare, total, text: { perShare: line(perShare, fmtUsd4), total: line(total, fmtUsd2) } };
}

/** One leg's walked ask levels with cumulative shares and cost. */
export function levelRows(levels) {
  let cumSize = 0, cumCost = 0;
  return levels.map((l) => {
    const cost = r6(l.price * l.size);
    cumSize = r6(cumSize + l.size); cumCost = r6(cumCost + cost);
    return { price: l.price, size: l.size, cumSize, cost, cumCost };
  });
}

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
    sizeUsd: e.edge ? r6(e.edge.shares * e.edge.perShareCost) : null,
  }));
}

/** Demo tamper: bump the first digit of the first level's size in the canonical books string. */
export function tamperCanonical(canonical) {
  const out = canonical.replace(/("size":)(\d)/, (_m, a, d) => `${a}${(Number(d) + 1) % 10}`);
  return out;
}
