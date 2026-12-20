// components/charts/axis.ts — the label half of the chart kit's pure core (PR 5.2): sizes, label geometry and
// auto-thinning. Kept free of d3 so the width-measuring island (ChartFrame, a client component) can use it without
// shipping d3 to the browser; kit.ts re-exports everything here.
import type { CSSProperties } from 'react';

/** Horizontal user units of every kit SVG (stretched to the measured width). */
export const VB_W = 1000;
/** IBM Plex Mono advances 0.6 em; at the 11 px floor that is 6.6 px. Rounded up so estimates never undercount. */
export const CHAR_PX = 6.9;
/** Minimum clear space between two x labels, px. */
export const LABEL_GAP_PX = 10;
/** Plot width assumed for the server render and first paint, before the island measures (a 375 px phone card). */
export const SSR_PLOT_WIDTH = 280;
/** Below this many points a chart says it is collecting and draws nothing (D16). */
export const MIN_POINTS = 2;

export type SeriesKey = 1 | 2 | 3 | 'ref';
/** A label along the x axis: `f` is its position as a fraction of the plot width, 0..1. */
export interface AxisLabel {
  f: number;
  text: string;
}
/** A label on the y axis: `y` is px from the top of the plot. */
export interface YLabel {
  y: number;
  text: string;
}

/** Estimated rendered width of a tick label at the 11 px floor. */
export const labelWidth = (text: string): number => text.length * CHAR_PX;

/** Left edge (px) of label `l` in a plot `width` px wide: centred on its position, clamped inside the plot. */
export function labelLeft(l: AxisLabel, width: number): number {
  const w = labelWidth(l.text);
  return Math.max(0, Math.min(width - w, l.f * width - w / 2));
}

/** How a label is anchored once clamped: hugging the left edge, the right edge, or centred. */
export function labelAnchor(l: AxisLabel, width: number): 'start' | 'end' | 'middle' {
  const w = labelWidth(l.text);
  if (l.f * width - w / 2 <= 0) return 'start';
  if (l.f * width + w / 2 >= width) return 'end';
  return 'middle';
}

/**
 * Auto-thinning for horizontal tick labels (they never rotate). Returns the indices to show: every k-th label from the
 * first, for the smallest k at which no two shown labels overlap (with `gap` px between) in a plot `width` px wide.
 * Labels must be in ascending `f`. One label always shows if there is any.
 */
export function thinLabels(labels: AxisLabel[], width: number, gap: number = LABEL_GAP_PX): number[] {
  const n = labels.length;
  if (n === 0) return [];
  for (let k = 1; k <= n; k++) {
    const idx: number[] = [];
    for (let i = 0; i < n; i += k) idx.push(i);
    let ok = true;
    for (let j = 1; j < idx.length && ok; j++) {
      const a = labels[idx[j - 1]];
      const b = labels[idx[j]];
      if (labelLeft(b, width) < labelLeft(a, width) + labelWidth(a.text) + gap) ok = false;
    }
    if (ok) return idx;
  }
  return [0];
}

/** Keeps an in-plot label inside the plot: an end-anchored label near the left edge flips to start, and vice versa. */
export function fitAnchor(f: number, anchor: 'start' | 'end' | 'middle'): 'start' | 'end' | 'middle' {
  if (anchor !== 'start' && f < 0.15) return 'start';
  if (anchor !== 'end' && f > 0.85) return 'end';
  return anchor;
}

/** SVG user units rounded to 0.1 (geometry only, never display text). */
export const u = (n: number): number => Math.round(n * 10) / 10;

/** Inline style placing an HTML overlay element at fraction `f` across the plot (CSS: left: calc(var(--f) * 100%)). */
export const atF = (f: number, extra: Record<string, string | number> = {}): CSSProperties => ({ ['--f' as string]: u(f * 1000) / 1000, ...extra });
