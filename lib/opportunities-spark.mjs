// lib/opportunities-spark.mjs — the net-per-share series behind a guaranteed card's sparkline (PR 5.3; plan 10.5:
// "Sparkline of net per share over the signal's life"). PURE, client-safe. Every point is a stored value: each logged
// event of the edge (opened / resized / closed, edge_events, written by the scan) carries the edge as it was then,
// and the current row is the latest point. Nothing is interpolated; fewer than two points draw no line (D16).
import { fmtCents, fmtDateTime } from './fmt.mjs';

export const SPARK_MAX_POINTS = 48;

/**
 * @param {{ at: string, nps: unknown }[]} events  logged events (any order), `nps` = the edge's netPerShare then
 * @param {{ at: string | null, nps: unknown } | null} current  the current row (computedAt, netPerShare)
 * @returns {{ at: string, value: number }[]}  time order, at most SPARK_MAX_POINTS (the latest kept)
 */
export function sparkSeries(events, current = null) {
  const pts = [];
  for (const e of [...(Array.isArray(events) ? events : []), ...(current ? [current] : [])]) {
    const t = Date.parse(e?.at ?? '');
    const v = typeof e?.nps === 'number' ? e.nps : Number(e?.nps);
    if (Number.isFinite(t) && e?.nps != null && Number.isFinite(v)) pts.push({ t, at: new Date(t).toISOString(), value: v });
  }
  pts.sort((a, b) => a.t - b.t);
  const dedup = pts.filter((p, i) => i === 0 || p.t !== pts[i - 1].t);
  return dedup.slice(-SPARK_MAX_POINTS).map(({ at, value }) => ({ at, value }));
}

/** "Net per share 0.4¢ now, from 0.2¢ on Dec 19, 10:02 UTC; low 0.2¢, high 0.5¢." ('' for no points). */
export function sparkSummary(name, pts) {
  if (!Array.isArray(pts) || pts.length === 0) return '';
  const first = pts[0];
  const last = pts[pts.length - 1];
  let lo = first;
  let hi = first;
  for (const p of pts) {
    if (p.value < lo.value) lo = p;
    if (p.value > hi.value) hi = p;
  }
  if (pts.length === 1) return `${name} ${fmtCents(last.value)} now.`;
  return `${name} ${fmtCents(last.value)} now, from ${fmtCents(first.value)} on ${fmtDateTime(first.at)}; low ${fmtCents(lo.value)}, high ${fmtCents(hi.value)}.`;
}
