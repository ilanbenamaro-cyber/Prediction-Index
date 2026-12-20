'use client';
// components/charts/ChartStepper.tsx — the keyboard and pointer island of the chart kit (PR 5.2). A focusable layer
// over the plot: ←/→ (or ↑/↓) step through the plotted points, Home/End jump to the ends, Escape clears; a pointer
// selects the nearest point. The selected point's values go to an aria-live readout under the chart (announced, and
// visible), and a guide line plus series-coloured dots mark it on the plot. All logic is the pure reducer in
// stepper.ts; only serializable props (positions and pre-formatted strings) cross from the server.
import { useId, useReducer, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { keyAction, nearestIndex, readout, stepReducer } from './stepper';
import { atF, type SeriesKey } from './axis';

export interface StepPoint {
  /** Position across the plot, 0..1 of its width. */
  x: number;
  /** Position down the plot, px (rows of a horizontal bar chart; the dot of a single-series point). */
  y?: number;
  /** Series dots on the guide line: y px and the series they belong to. */
  dots?: { y: number; s: SeriesKey }[];
  /** The readout for this point, pre-formatted on the server, e.g. "Dec 17 · YES 62%". */
  text: string;
}

export interface StepperProps {
  points: StepPoint[];
  /** What the layer is, for screen readers, e.g. "Price history, 30 points". */
  label: string;
  height: number;
  padL: number;
  padR?: number;
  /** 'v': a vertical guide, points ordered left to right; 'h': a horizontal guide, rows ordered top to bottom. */
  guide?: 'v' | 'h';
}

const sKey = (s: SeriesKey) => (s === 'ref' ? 'ref' : String(s));

export function ChartStepper({ points, label, height, padL, padR = 8, guide = 'v' }: StepperProps) {
  const [st, dispatch] = useReducer(stepReducer, { i: null, n: points.length });
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const sel = st.i == null ? null : points[st.i];

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const a = keyAction(e.key);
    if (!a) return;
    e.preventDefault();
    dispatch(a);
  };
  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const i =
      guide === 'h'
        ? nearestIndex(
            points.map((p) => p.y ?? 0),
            e.clientY - r.top,
          )
        : nearestIndex(
            points.map((p) => p.x),
            (e.clientX - r.left) / r.width,
          );
    if (i >= 0) dispatch({ type: 'set', i });
  };
  const onLeave = () => {
    if (typeof document !== 'undefined' && document.activeElement === ref.current) return;
    dispatch({ type: 'clear' });
  };

  return (
    <>
      <div
        ref={ref}
        className="ck-overlay"
        tabIndex={0}
        role="group"
        aria-label={`${label}. Use the left and right arrow keys to read each point.`}
        aria-describedby={`${id}-ro`}
        data-field="chart-stepper"
        style={{ left: `${padL}px`, right: `${padR}px`, height: `${height}px` }}
        onKeyDown={onKey}
        onPointerMove={onPointer}
        onPointerDown={onPointer}
        onPointerLeave={onLeave}
      >
        {sel && guide === 'v' && <span className="ck-guide ck-guide-v" style={atF(sel.x)} />}
        {sel && guide === 'h' && sel.y != null && <span className="ck-guide ck-guide-h" style={{ top: `${sel.y}px` }} />}
        {sel && (sel.dots ?? []).map((d, k) => <span key={k} className="ck-mark" data-s={sKey(d.s)} style={atF(sel.x, { top: `${d.y}px` })} />)}
      </div>
      <p id={`${id}-ro`} className="ck-readout" aria-live="polite" aria-atomic="true" data-field="chart-readout">
        {readout(
          points.map((p) => p.text),
          st.i,
        )}
      </p>
    </>
  );
}
