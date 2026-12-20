'use client';
// components/charts/ChartFrame.tsx — the width-measuring island of the chart kit (PR 5.2). It lays out a chart's
// plot (the server-rendered SVG passed as children) between an HTML y-label gutter and an HTML x-label row, measures
// the plot's width with a ResizeObserver, and shows only the x labels that fit side by side at that width (kit.ts
// thinLabels). Labels are HTML at the 11 px floor, so text never shrinks with the chart; it thins instead of rotating.
// Before the first measurement it lays out for a phone-width plot (SSR_PLOT_WIDTH), so the server render never
// overflows. This is the chart's one role="img", named by the generated summary sentence.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { SSR_PLOT_WIDTH, atF, labelAnchor, thinLabels, type AxisLabel, type YLabel } from './axis';

export interface FrameProps {
  /** The chart's accessible name: the generated one-sentence summary. */
  summary: string;
  /** Plot height, px (the SVG's viewBox height). */
  height: number;
  /** y-label gutter width, px (kit.ts gutter). */
  padL: number;
  /** right margin, px (room for the last x label's overhang or right-hand labels). */
  padR?: number;
  xLabels?: AxisLabel[];
  yLabels?: YLabel[];
  /** Labels placed inside the plot (direct labels, reference-line names): x as a fraction, y in px. */
  marks?: { f: number; y: number; text: string; anchor?: 'start' | 'end' | 'middle' }[];
  children: ReactNode;
}

export function ChartFrame({ summary, height, padL, padR = 8, xLabels = [], yLabels = [], marks = [], children }: FrameProps) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>(SSR_PLOT_WIDTH);

  useEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWidth(Math.round(w));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shown = thinLabels(xLabels, width);
  return (
    <div
      className="ck-frame"
      role="img"
      aria-label={summary}
      data-width={width}
      style={{ gridTemplateColumns: `${padL}px minmax(0, 1fr) ${padR}px`, gridTemplateRows: `${height}px auto` }}
    >
      <div className="ck-y" aria-hidden="true">
        {yLabels.map((l, i) => (
          <span key={i} className="ck-tick" style={{ top: `${l.y}px` }}>
            {l.text}
          </span>
        ))}
      </div>
      <div className="ck-plot" ref={plotRef}>
        {children}
        {marks.map((m, i) => (
          <span key={i} className="ck-lbl" data-a={m.anchor ?? 'start'} style={atF(m.f, { top: `${m.y}px` })} aria-hidden="true">
            {m.text}
          </span>
        ))}
      </div>
      <div className="ck-x" aria-hidden="true">
        {shown.map((i) => {
          const l = xLabels[i];
          return (
            <span key={i} className="ck-tick" data-a={labelAnchor(l, width)} style={atF(l.f)}>
              {l.text}
            </span>
          );
        })}
      </div>
    </div>
  );
}
