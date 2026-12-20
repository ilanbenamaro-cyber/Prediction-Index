// components/charts/Sparkline.tsx — a word-sized trend line (PR 5.2; plan 10.5: net per share on guaranteed cards,
// a 7-day line per watchlist row). Server component, no axes, no interaction: its accessible name is the generated
// summary (start, now, low, high), which carries every value a sparkline can show. It is the kit's one chart without
// a stepper; pass `showData` to add the "Show data" table where the sparkline stands alone. Fewer than two points →
// a "collecting" word, never a line (D16). Colour: --ch-1, with the latest point as a dot.
// `timed` (PR 5.3) plots timestamped points on a time axis instead of days: a guaranteed card's net per share over
// the edge's logged life (lib/opportunities-spark.mjs), where a whole life can fit inside one day.
import { fmtCents, fmtDayShort, fmtPct, fmtUnit, fmtUsd } from '@/lib/fmt.mjs';
import { sparkSummary, type TimedValue } from '@/lib/opportunities-spark.mjs';
import { DataTable } from './ChartShell';
import { VB_W, collecting, dayMs, dotsPath, linePath, valueDomain, xScale, yScale } from './kit';
import { seriesSummary, type DatedValue } from './summary';

export type SparkFormat = 'pct' | 'cents' | 'usd' | 'unit';

export function sparkFmt(format: SparkFormat, unit = ''): (v: number) => string {
  if (format === 'pct') return (v) => fmtPct(v, { digits: 1 });
  if (format === 'cents') return (v) => fmtCents(v);
  if (format === 'usd') return (v) => fmtUsd(v);
  return (v) => fmtUnit(v, unit);
}

export function Sparkline({
  name,
  points,
  format = 'pct',
  unit = '',
  width = 96,
  height = 28,
  today = null,
  showData = false,
  timed,
}: {
  /** What the line is, for its summary, e.g. "Net per share". */
  name: string;
  points: DatedValue[];
  format?: SparkFormat;
  unit?: string;
  /** Box size in px (the line stretches to fill it). */
  width?: number;
  height?: number;
  today?: string | null;
  showData?: boolean;
  /** Timestamped points (ISO `at`), plotted on a time axis; `points` is ignored when given. */
  timed?: TimedValue[];
}) {
  if (timed) return <TimedSparkline name={name} pts={timed} width={width} height={height} />;
  const pts = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const state = collecting(pts.length);
  if (state.status === 'collecting') {
    return (
      <span className="ck-spark ck-spark-empty" data-chart="sparkline" data-status="collecting" data-field="sparkline">
        collecting
      </span>
    );
  }
  const show = sparkFmt(format, unit);
  const xs = xScale(dayMs(pts[0].date), dayMs(pts[pts.length - 1].date));
  const dom = valueDomain(pts.map((p) => p.value));
  const ys = yScale(dom.lo, dom.hi, 3, height - 3);
  const xy = pts.map((p) => [xs(dayMs(p.date)), ys(p.value)] as [number, number]);
  const summary = seriesSummary(name, pts, show, today);
  return (
    <span className="ck-spark" data-chart="sparkline" data-status="ok" data-plotted={pts.length} data-field="sparkline">
      <span role="img" aria-label={summary} style={{ display: 'block', width: `${width}px`, height: `${height}px` }}>
        <svg viewBox={`0 0 ${VB_W} ${height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <path className="ck-line is-thin" data-s="1" d={linePath(xy)} />
          <path className="ck-dots" data-s="1" d={dotsPath([xy[xy.length - 1]])} />
        </svg>
      </span>
      {showData && (
        <DataTable
          t={{
            caption: `${name} by day`,
            columns: ['Date', name],
            rows: pts.map((p) => [fmtDayShort(p.date, { year: true }), show(p.value)]),
          }}
        />
      )}
    </span>
  );
}

/** The timed variant: x = time (ms), same marks and colour; values in cents (net per share). */
function TimedSparkline({ name, pts: raw, width, height }: { name: string; pts: TimedValue[]; width: number; height: number }) {
  const pts = [...raw].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (collecting(pts.length).status === 'collecting') {
    return (
      <span className="ck-spark ck-spark-empty" data-chart="sparkline" data-status="collecting" data-field="sparkline">
        collecting
      </span>
    );
  }
  const xs = xScale(Date.parse(pts[0].at), Date.parse(pts[pts.length - 1].at));
  const dom = valueDomain(pts.map((p) => p.value));
  const ys = yScale(dom.lo, dom.hi, 3, height - 3);
  const xy = pts.map((p) => [xs(Date.parse(p.at)), ys(p.value)] as [number, number]);
  return (
    <span className="ck-spark" data-chart="sparkline" data-status="ok" data-plotted={pts.length} data-field="sparkline">
      <span role="img" aria-label={sparkSummary(name, pts)} style={{ display: 'block', width: `${width}px`, height: `${height}px` }}>
        <svg viewBox={`0 0 ${VB_W} ${height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <path className="ck-line is-thin" data-s="1" d={linePath(xy)} />
          <path className="ck-dots" data-s="1" d={dotsPath([xy[xy.length - 1]])} />
        </svg>
      </span>
    </span>
  );
}
