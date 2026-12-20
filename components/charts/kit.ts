// components/charts/kit.ts — the chart kit's pure core (PR 5.2, plan 10.5). No React, no DOM: scales, ticks, label
// thinning, path strings and the collecting rule, so every chart lays out the same way and the logic is unit-tested.
//
// How a kit chart is drawn: the SVG holds only marks, in a viewBox VB_W units wide and exactly `height` px tall, with
// preserveAspectRatio="none" so it stretches sideways with the card while staying 1:1 vertically. Strokes use
// vector-effect: non-scaling-stroke (globals.css), and point marks are zero-length round-capped strokes, so neither
// distorts. Every piece of text (ticks, labels, readouts) is HTML set at the type scale (11 px floor), never SVG text
// that shrinks with the box. The width-measuring island (ChartFrame) thins the x labels to what fits.
import { scaleLinear, scaleUtc } from 'd3-scale';
import { line, area, curveLinear, curveStepAfter } from 'd3-shape';
import { extent } from 'd3-array';

export * from './axis';
import { MIN_POINTS, VB_W, labelWidth } from './axis';

const DAY_MS = 86_400_000;
/** Round tick values inside [lo, hi] (d3-scale's linear ticks: 1/2/5 × 10ⁿ steps). */
export function linearTicks(lo: number, hi: number, count = 5): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  if (hi === lo) return [lo];
  return scaleLinear().domain([lo, hi]).ticks(count);
}

/**
 * Date ticks for a daily series spanning [loMs, hiMs]: d3's UTC time ticks, kept only on whole days (a two-day
 * window would otherwise tick every six hours and print the same day twice). Falls back to the two ends.
 */
export function dayTicks(loMs: number, hiMs: number, count = 8): number[] {
  if (!(hiMs > loMs)) return Number.isFinite(loMs) ? [loMs] : [];
  const days = scaleUtc()
    .domain([new Date(loMs), new Date(hiMs)])
    .ticks(count)
    .map((d) => d.getTime())
    .filter((t) => t % DAY_MS === 0);
  return days.length >= 2 ? days : [loMs, hiMs];
}

/** Width of the y-label gutter (px) for these labels, at the 11 px floor. */
export function gutter(texts: string[], min = 28): number {
  return Math.max(min, Math.ceil(Math.max(0, ...texts.map(labelWidth))) + 8);
}

/** ms since epoch of a 'YYYY-MM-DD' day (UTC midnight). */
export const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);

/** A linear x scale from a domain onto [0, VB_W], degenerate-safe (a single value sits at the left edge). */
export function xScale(lo: number, hi: number): (v: number) => number {
  const s = scaleLinear()
    .domain([lo, hi === lo ? lo + 1 : hi])
    .range([0, VB_W]);
  return (v) => s(v);
}

/** A linear y scale from a domain onto [bottom, top] px (larger values higher), degenerate-safe. */
export function yScale(lo: number, hi: number, top: number, bottom: number): (v: number) => number {
  const s = scaleLinear()
    .domain([lo, hi === lo ? lo + 1 : hi])
    .range([bottom, top]);
  return (v) => s(v);
}

/** A padded value domain for non-probability values (10% each side; a flat series gets ±5% of its level, or ±1). */
export function valueDomain(values: number[]): { lo: number; hi: number } {
  const [mn, mx] = extent(values.filter((v) => Number.isFinite(v)));
  if (mn == null || mx == null) return { lo: 0, hi: 1 };
  const pad = (mx - mn) * 0.1 || Math.abs(mx) * 0.05 || 1;
  return { lo: mn - pad, hi: mx + pad };
}

type XY = [number, number];
const r1 = (v: number) => Math.round(v * 10) / 10;

/** SVG path for a polyline through the given [x, y] points (d3-shape), or '' with fewer than two. */
export function linePath(pts: XY[], step = false): string {
  if (pts.length < 2) return '';
  const g = line<XY>()
    .x((p) => r1(p[0]))
    .y((p) => r1(p[1]))
    .curve(step ? curveStepAfter : curveLinear);
  return g(pts) ?? '';
}

/** SVG path for the filled region between y0 and y1 at each x (d3-shape area). */
export function areaPath(pts: { x: number; y0: number; y1: number }[]): string {
  if (pts.length < 2) return '';
  const g = area<{ x: number; y0: number; y1: number }>()
    .x((p) => r1(p.x))
    .y0((p) => r1(p.y0))
    .y1((p) => r1(p.y1));
  return g(pts) ?? '';
}

/** One zero-length subpath per point: drawn with a round cap and a non-scaling stroke, each is a true circle. */
export const dotsPath = (pts: XY[]): string => pts.map(([x, y]) => `M${r1(x)},${r1(y)}h0`).join('');

/**
 * Splits a line into runs of solid and dashed segments: segment i→i+1 is dashed when either end is flagged (a
 * low-confidence day). Returns each run's points, so a run can be drawn as one path with its own style.
 */
export function segmentRuns(pts: XY[], flagged: boolean[]): { dashed: boolean; pts: XY[] }[] {
  const runs: { dashed: boolean; pts: XY[] }[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dashed = !!(flagged[i - 1] || flagged[i]);
    const last = runs[runs.length - 1];
    if (last && last.dashed === dashed) last.pts.push(pts[i]);
    else runs.push({ dashed, pts: [pts[i - 1], pts[i]] });
  }
  return runs;
}

export type CollectState = { status: 'ok' } | { status: 'collecting'; have: number; need: number };

/** The collecting rule (D16): fewer than `need` points → { status: 'collecting' }, never a line through nothing. */
export function collecting(have: number, need: number = MIN_POINTS): CollectState {
  return have >= need ? { status: 'ok' } : { status: 'collecting', have: Math.max(0, have), need };
}

/** 'YYYY-MM-DD' of a UTC ms timestamp. */
export const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Decimal places that keep neighbouring ticks distinct: the step's magnitude in the display unit (×100 for %). */
export function tickDigits(ticks: number[], scale = 1): number {
  if (ticks.length < 2) return 0;
  const step = Math.abs(ticks[1] - ticks[0]) * scale;
  if (!(step > 0) || step >= 1) return 0;
  return Math.min(4, Math.ceil(-Math.log10(step) - 1e-9));
}
