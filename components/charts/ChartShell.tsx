// components/charts/ChartShell.tsx — the frame every kit chart renders through (PR 5.2, plan 10.5). Server component.
// One <figure> per chart with: a title and (from two series up) a legend; the chart itself as ONE role="img" named by
// its generated summary sentence (ChartFrame for SVG charts, a plain div for HTML ones); the keyboard/pointer stepper
// with its aria-live readout; and a "Show data" <details> table whose rows are exactly the plotted points. A chart
// with too few points renders the collecting copy instead (D16), never an empty axis or a line through nothing.
import type { ReactNode } from 'react';
import { ChartFrame } from './ChartFrame';
import { ChartStepper, type StepPoint } from './ChartStepper';
import { VB_W, type AxisLabel, type SeriesKey, type YLabel } from './axis';
import type { CollectState } from './kit';

export interface TableSpec {
  caption: string;
  /** Column headers; the first column is the row header (a date, a level, a label). */
  columns: string[];
  rows: string[][];
}

export interface LegendItem {
  label: string;
  s: SeriesKey;
  style?: 'line' | 'dash' | 'band' | 'bar' | 'soft' | 'dot' | 'ring';
}

export interface ChartShellProps {
  /** Which kit chart this is (data-chart), e.g. "price-history". */
  kind: string;
  field?: string;
  title?: string;
  legend?: LegendItem[];
  summary: string;
  state: CollectState;
  /** Copy for the collecting state; defaults to "Collecting data: N of M points so far…". */
  collectingText?: string;
  /** SVG charts: plot height (px), gutters, axis labels, in-plot labels and the marks. */
  height?: number;
  padL?: number;
  padR?: number;
  xLabels?: AxisLabel[];
  yLabels?: YLabel[];
  marks?: { f: number; y: number; text: string; anchor?: 'start' | 'end' | 'middle' }[];
  svg?: ReactNode;
  /** HTML charts (horizontal bars): the body, rendered inside the role="img" box instead of an SVG frame. */
  body?: ReactNode;
  /** Stepper positions (one per plotted point, in table order) and what the layer is called. */
  points?: StepPoint[];
  stepLabel?: string;
  guide?: 'v' | 'h';
  /** How many x positions the chart plots; must equal table.rows.length (test/chart-kit.test.js holds this). */
  plotted: number;
  table: TableSpec;
  note?: ReactNode;
  /** Extra content under the plot and before the table (e.g. an expander for more rows). */
  after?: ReactNode;
}

export function collectingCopy(have: number, need: number): string {
  return `Collecting data: ${have} of ${need} points so far. The chart appears once there are ${need}.`;
}

export function Legend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="ck-legend" data-field="chart-legend">
      {items.map((it) => (
        <li key={it.label}>
          <span className="ck-key" data-s={it.s === 'ref' ? 'ref' : String(it.s)} data-k={it.style ?? 'line'} aria-hidden="true" />
          {it.label}
        </li>
      ))}
    </ul>
  );
}

export function DataTable({ t }: { t: TableSpec }) {
  return (
    <details className="ck-data" data-field="chart-data">
      <summary>Show data</summary>
      <div className="ck-scroll">
        <table>
          <caption>{t.caption}</caption>
          <thead>
            <tr>
              {t.columns.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r, i) => (
              <tr key={i}>
                {r.map((cell, j) =>
                  j === 0 ? (
                    <th key={j} scope="row">
                      {cell}
                    </th>
                  ) : (
                    <td key={j}>{cell}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function ChartShell(p: ChartShellProps) {
  const head =
    p.title || (p.legend && p.legend.length >= 2) ? (
      <div className="ck-head">
        {p.title && <div className="ck-title">{p.title}</div>}
        {p.legend && p.legend.length >= 2 && p.state.status === 'ok' && <Legend items={p.legend} />}
      </div>
    ) : null;

  if (p.state.status === 'collecting') {
    return (
      <figure className="ck" data-chart={p.kind} data-field={p.field} data-status="collecting">
        {head}
        <div className="ck-collecting" data-field="chart-collecting">
          {p.collectingText ?? collectingCopy(p.state.have, p.state.need)}
        </div>
      </figure>
    );
  }

  const height = p.height ?? 160;
  const padL = p.padL ?? 0;
  const padR = p.padR ?? 8;
  return (
    <figure className="ck" data-chart={p.kind} data-field={p.field} data-status="ok" data-plotted={p.plotted}>
      {head}
      <div className="ck-body">
        {p.body != null ? (
          <div className="ck-html" role="img" aria-label={p.summary}>
            {p.body}
          </div>
        ) : (
          <ChartFrame summary={p.summary} height={height} padL={padL} padR={padR} xLabels={p.xLabels} yLabels={p.yLabels} marks={p.marks}>
            <svg viewBox={`0 0 ${VB_W} ${height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
              {p.svg}
            </svg>
          </ChartFrame>
        )}
        {p.points && p.points.length > 0 && (
          <ChartStepper points={p.points} label={p.stepLabel ?? p.title ?? 'Chart'} height={height} padL={padL} padR={padR} guide={p.guide} />
        )}
      </div>
      {p.after}
      {p.note && <p className="ck-note">{p.note}</p>}
      <DataTable t={p.table} />
    </figure>
  );
}
