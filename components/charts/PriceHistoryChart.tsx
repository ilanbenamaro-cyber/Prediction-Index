// components/charts/PriceHistoryChart.tsx — price history on the chart kit (PR 5.2; replaces zones/HistoryChart).
// Server component. Three shapes of input, one y-axis per chart always:
//   • one headline line (binary YES, touch midpoint, categorical leader, ladder median before history accrues);
//   • several probability lines on one % axis (touch sides, categorical outcomes; at most three, the kit's series);
//   • a ladder's series, drawn as TWO charts instead of the old dual-axis one: chance above each level (%), and the
//     implied median and mean in the ladder's unit with the P25–P75 band behind them.
// The 7D / 30D / 90D / ALL switch is a radio group (not components/ui Tabs: those are URL links, and no page puts the
// range in its URL yet); each window is rendered on the server and CSS (:has) shows the
// checked one, so the switch needs no JavaScript. Windows that hold the same points share one panel. Low-confidence
// days dash the segments that touch them. Fewer than two points in a window → the collecting copy, never a line.
import { probDomain } from '@/lib/chart-hover.mjs';
import { isProbKind } from '@/lib/deadline-cdf-format.mjs';
import { fmtDayShort, fmtPct, fmtUnit } from '@/lib/fmt.mjs';
import { SrOnly } from '@/components/ui/SrOnly';
import { ChartShell, type LegendItem } from './ChartShell';
import type { StepPoint } from './ChartStepper';
import {
  VB_W,
  u,
  areaPath,
  collecting,
  dayMs,
  dayTicks,
  dotsPath,
  gutter,
  isoDay,
  linePath,
  linearTicks,
  segmentRuns,
  tickDigits,
  valueDomain,
  xScale,
  yScale,
} from './kit';
import { seriesSummaries } from './summary';

export interface HistoryPoint {
  date: string;
  value: number;
}
export interface ChartLine {
  key: string;
  label?: string;
  threshold?: number;
  points: HistoryPoint[];
  faint?: boolean;
  dashed?: boolean;
}
export interface BandPoint {
  date: string;
  lo: number;
  hi: number;
}
export interface ChartSeries {
  dual: boolean;
  probLines: ChartLine[];
  valueLines: ChartLine[];
  lowDays: string[];
  band?: BandPoint[] | null;
}

const RANGES: { key: string; days: number | null }[] = [
  { key: '7D', days: 7 },
  { key: '30D', days: 30 },
  { key: '90D', days: 90 },
  { key: 'ALL', days: null },
];
const DEFAULT_RANGE = '30D';
const DAY = 86_400_000;
const H = 180;
const TOP = 8;
const BOT = H - 8;
/** The kit has three series colours; a fourth line would need a generated hue, so the chart shows the first three. */
export const MAX_LINES = 3;

/** One plotted line: its name, series slot and points (date order). */
export interface TimeLine {
  name: string;
  s: 1 | 2 | 3;
  pts: HistoryPoint[];
  dash?: boolean;
}

const sorted = <T extends { date: string }>(pts: T[]): T[] => [...pts].sort((a, b) => a.date.localeCompare(b.date));
const unitPfx = (unit: string) => (unit === '%' ? '' : '$');

/** The points of `pts` inside a window of `days` ending at `lastDate` (null = all). */
export function windowed<T extends { date: string }>(pts: T[], lastDate: string | null, days: number | null): T[] {
  if (days == null || lastDate == null) return pts;
  const from = dayMs(lastDate) - days * DAY;
  return pts.filter((p) => dayMs(p.date) >= from);
}

/**
 * A dated multi-line chart on one y-axis (probability or value). `lines[0]` is the primary series: fewer than two of
 * its points → collecting. Exported for the kit's own use (TimingCurveChart shares nothing else) and the tests.
 */
export function TimeLinesChart({
  kind,
  title,
  lines,
  band = null,
  prob,
  unit = '',
  lowDays = [],
  today = null,
  collectingText,
  field,
}: {
  kind: string;
  title?: string;
  lines: TimeLine[];
  band?: BandPoint[] | null;
  prob: boolean;
  unit?: string;
  lowDays?: string[];
  today?: string | null;
  collectingText?: string;
  field?: string;
}) {
  const shown = lines.slice(0, MAX_LINES).map((l) => ({ ...l, pts: sorted(l.pts) }));
  const state = collecting(shown[0]?.pts.length ?? 0);
  const show = (v: number) => (prob ? fmtPct(v, { digits: v < 0.1 || v > 0.9 ? 1 : 0 }) : fmtUnit(v, unit));
  const legend: LegendItem[] = shown.map((l) => ({ label: l.name, s: l.s, style: l.dash ? 'dash' : 'line' }));
  if (band && band.length >= 2) legend.push({ label: 'P25–P75 band', s: 1, style: 'band' });
  const dates = [...new Set(shown.flatMap((l) => l.pts.map((p) => p.date)))].sort();
  if (state.status === 'collecting') {
    return (
      <ChartShell
        kind={kind}
        field={field}
        title={title}
        summary=""
        state={state}
        collectingText={collectingText}
        plotted={0}
        table={{ caption: '', columns: [], rows: [] }}
      />
    );
  }

  const x0 = dayMs(dates[0]);
  const x1 = dayMs(dates[dates.length - 1]);
  const xs = xScale(x0, x1);
  const bandPts = band && band.length >= 2 ? sorted(band) : null;
  const vals = [...shown.flatMap((l) => l.pts.map((p) => p.value)), ...(bandPts ?? []).flatMap((b) => [b.lo, b.hi])];
  const dom = prob ? probDomain(vals) : valueDomain(vals);
  const ys = yScale(dom.lo, dom.hi, TOP, BOT);
  const yt = linearTicks(dom.lo, dom.hi, 4);
  const dig = tickDigits(yt, prob ? 100 : 1);
  const tickText = (v: number) => (prob ? fmtPct(v, { digits: dig, floor: false }) : fmtUnit(v, unit, { digits: Math.max(dig, 0) }));
  const yLabels = yt.map((v) => ({ y: ys(v), text: tickText(v) }));
  const xLabels = dayTicks(x0, x1, 8).map((t) => ({ f: xs(t) / VB_W, text: fmtDayShort(isoDay(t)) }));
  const low = new Set(lowDays);
  const sparse = dates.length <= 14;

  const svg = (
    <>
      <path className="ck-grid" d={yt.map((v) => `M0,${u(ys(v))}H${VB_W}`).join('')} />
      {bandPts && (
        <path className="ck-band" data-field="hist-iqr-band" d={areaPath(bandPts.map((b) => ({ x: xs(dayMs(b.date)), y0: ys(b.lo), y1: ys(b.hi) })))} />
      )}
      {shown.map((l) => {
        const xy = l.pts.map((p) => [xs(dayMs(p.date)), ys(p.value)] as [number, number]);
        const runs = segmentRuns(
          xy,
          l.pts.map((p) => low.has(p.date)),
        );
        return (
          <g key={l.name} data-s={l.s} data-n={l.pts.length}>
            {runs.map((r, i) => (
              <path key={i} className={`ck-line${r.dashed || l.dash ? ' is-dash' : ''}`} data-s={l.s} d={linePath(r.pts)} />
            ))}
            {sparse && <path className="ck-dots" data-s={l.s} d={dotsPath(xy)} />}
          </g>
        );
      })}
    </>
  );

  const at = (l: TimeLine, d: string) => l.pts.find((p) => p.date === d);
  const bandAt = (d: string) => bandPts?.find((b) => b.date === d);
  const points: StepPoint[] = dates.map((d) => {
    const parts = shown.map((l) => {
      const p = at(l, d);
      return p ? `${l.name} ${show(p.value)}` : null;
    });
    const b = bandAt(d);
    if (b) parts.push(`P25–P75 ${fmtUnit(b.lo, unit)}–${fmtUnit(b.hi, unit)}`);
    return {
      x: xs(dayMs(d)) / VB_W,
      dots: shown.flatMap((l) => {
        const p = at(l, d);
        return p ? [{ y: ys(p.value), s: l.s }] : [];
      }),
      text: `${fmtDayShort(d, { year: true })}: ${parts.filter(Boolean).join(', ')}${low.has(d) ? ' (low confidence)' : ''}`,
    };
  });
  const columns = ['Date', ...shown.map((l) => l.name), ...(bandPts ? ['P25–P75'] : [])];
  const rows = dates.map((d) => [
    fmtDayShort(d, { year: true }),
    ...shown.map((l) => {
      const p = at(l, d);
      return p ? show(p.value) : '—';
    }),
    ...(bandPts ? [bandAt(d) ? `${fmtUnit(bandAt(d)!.lo, unit)}–${fmtUnit(bandAt(d)!.hi, unit)}` : '—'] : []),
  ]);
  const summary = seriesSummaries(
    shown.map((l) => ({ name: l.name, pts: l.pts })),
    show,
    today,
  );

  return (
    <ChartShell
      kind={kind}
      field={field}
      title={title}
      legend={legend}
      summary={summary}
      state={state}
      height={H}
      padL={gutter(yLabels.map((l) => l.text))}
      padR={12}
      xLabels={xLabels}
      yLabels={yLabels}
      svg={svg}
      points={points}
      stepLabel={`${title ?? 'History'}, ${dates.length} days`}
      plotted={dates.length}
      table={{ caption: `${title ?? 'History'} by day`, columns, rows }}
      note={lowDays.some((d) => dates.includes(d)) ? 'Dashed segments touch a low-confidence day.' : undefined}
    />
  );
}

function collectingText(range: string, emptyText: string | null): string {
  if (emptyText) return emptyText;
  return `Collecting history: the chart appears once ${range === 'ALL' ? 'two or more' : `two or more in the last ${range.toLowerCase()}`} daily snapshots exist.`;
}

/** The charts of one window. */
function Panel({
  win,
  points,
  kind,
  unit,
  label,
  series,
  emptyText,
  today,
}: {
  win: string;
  points: HistoryPoint[];
  kind: string;
  unit: string;
  label: string;
  series: ChartSeries | null;
  emptyText: string | null;
  today: string | null;
}) {
  const days = RANGES.find((r) => r.key === win)?.days ?? null;
  const text = collectingText(win, emptyText);
  if (series && (series.dual || series.probLines.length > 0)) {
    const all = [...series.probLines, ...series.valueLines].flatMap((l) => l.points.map((p) => p.date)).sort();
    const last = all.length ? all[all.length - 1] : null;
    const prob: TimeLine[] = series.probLines.map((l, i) => ({
      name: l.threshold != null ? `P(>${unitPfx(unit)}${l.threshold}${unit})` : (l.label ?? l.key),
      s: ((i % 3) + 1) as 1 | 2 | 3,
      pts: windowed(sorted(l.points), last, days),
    }));
    if (!series.dual) {
      return (
        <TimeLinesChart
          kind="price-history"
          title={`${label} over time`}
          lines={prob}
          prob
          lowDays={series.lowDays}
          today={today}
          collectingText={text}
          field="history-svg"
        />
      );
    }
    const value: TimeLine[] = series.valueLines.map((l) => ({
      name: l.label ?? l.key,
      s: l.key === 'median' ? 1 : 2,
      pts: windowed(sorted(l.points), last, days),
      dash: l.key !== 'median',
    }));
    const band = series.band ? windowed(sorted(series.band), last, days) : null;
    return (
      <>
        {value.length > 0 && (
          <TimeLinesChart
            kind="price-history"
            title="Implied value over time"
            lines={value}
            band={band}
            prob={false}
            unit={unit}
            lowDays={series.lowDays}
            today={today}
            collectingText={text}
            field="history-svg"
          />
        )}
        {prob.length > 0 && (
          <TimeLinesChart kind="price-history" title="Chance above each level" lines={prob} prob lowDays={series.lowDays} today={today} collectingText={text} />
        )}
      </>
    );
  }
  const pts = sorted(points ?? []);
  const last = pts.length ? pts[pts.length - 1].date : null;
  return (
    <TimeLinesChart
      kind="price-history"
      title={`${label} over time`}
      lines={[{ name: label, s: 1, pts: windowed(pts, last, days) }]}
      prob={isProbKind(kind)}
      unit={unit}
      today={today}
      collectingText={text}
      field="history-svg"
    />
  );
}

/** The dates a window would plot, as a key: windows with the same key share one panel. */
function windowKey(points: HistoryPoint[], series: ChartSeries | null, days: number | null): string {
  const dates = series ? [...series.probLines, ...series.valueLines].flatMap((l) => l.points.map((p) => p.date)) : points.map((p) => p.date);
  const all = [...new Set(dates)].sort();
  const last = all.length ? all[all.length - 1] : null;
  const kept = windowed(
    all.map((date) => ({ date })),
    last,
    days,
  );
  return kept.length ? `${kept[0].date}|${kept.length}` : 'none';
}

export function PriceHistoryChart({
  name,
  points,
  kind,
  unit = '',
  label = 'Value',
  series = null,
  emptyText = null,
  today = null,
}: {
  /** Unique per page: names the range radio group. */
  name: string;
  points: HistoryPoint[];
  kind: string;
  unit?: string;
  label?: string;
  series?: ChartSeries | null;
  /** Shown in place of the collecting copy while the whole history has fewer than two days (why there is none yet:
   *  lib/format-detail.mjs historyEmptyText). */
  emptyText?: string | null;
  today?: string | null;
}) {
  const allDates = new Set([
    ...(points ?? []).map((p) => p.date),
    ...(series ? [...series.probLines, ...series.valueLines].flatMap((l) => l.points.map((p) => p.date)) : []),
  ]);
  const empty = allDates.size < 2 ? emptyText : null;
  const groups = new Map<string, string[]>();
  for (const r of RANGES) {
    const k = windowKey(points ?? [], series, r.days);
    groups.set(k, [...(groups.get(k) ?? []), r.key]);
  }
  const group = `ck-range-${name.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  return (
    <div className="ck-hist" data-field="history-chart">
      <fieldset className="ck-ranges">
        <legend>
          <SrOnly>Time range</SrOnly>
        </legend>
        {RANGES.map((r) => (
          <label key={r.key} className="ck-range">
            <input type="radio" name={group} value={r.key} defaultChecked={r.key === DEFAULT_RANGE} />
            {r.key}
          </label>
        ))}
      </fieldset>
      {[...groups.values()].map((wins) => (
        <div key={wins.join(' ')} className="ck-panel" data-r={wins.join(' ')}>
          <Panel win={wins[wins.length - 1]} points={points} kind={kind} unit={unit} label={label} series={series} emptyText={empty} today={today} />
        </div>
      ))}
    </div>
  );
}
