// components/charts/TimingCurveChart.tsx — a deadline ladder's timing curve on the chart kit (PR 5.2; wired into the
// deadline view by a later PR). Server component, all values stored on the record (D37, PR 4.7):
//   • cumulative steps: the adjusted chance it has happened by each priced date (derived.legs adjusted_probability),
//     held flat to the next date (nothing is filled in between dates);
//   • window bars: the chance it happens in each window between two dates (derived.windows probability), with the
//     quotes' bounds (windows[].bounds low–high) as a whisker; the median window is ringed;
//   • "after the last date or never" has no place on a time axis, so it is stated in the note, not drawn.
// No curve unless the record proves the dates nest (hasCurve); fewer than two dates on the curve → collecting (D16).
import { fmtDayShort, fmtPct } from '@/lib/fmt.mjs';
import { ChartShell } from './ChartShell';
import type { StepPoint } from './ChartStepper';
import { VB_W, u, collecting, dayMs, dotsPath, gutter, isoDay, linePath, linearTicks, tickDigits, xScale, yScale } from './kit';
import { sentence } from './summary';

const H = 190;
const TOP = 8;
const BOT = H - 4;

export interface TimingLeg {
  label: string;
  deadline: string;
  adjusted_probability: number | null;
}
export interface TimingWindow {
  from: string | null;
  to: string | null;
  probability: number;
  bounds?: { low: number | null; high: number | null } | null;
}

const asPct = (v: number) => fmtPct(v, { digits: v < 0.1 ? 1 : 0 });

export function TimingCurveChart({
  legs,
  windows,
  hasCurve,
  asOf,
  medianIdx = null,
}: {
  legs: TimingLeg[];
  windows: TimingWindow[];
  /** The record proved the dates nest (D37); without it there is no curve. */
  hasCurve: boolean;
  /** The day the prices were read (YYYY-MM-DD): where the first window starts on the axis. */
  asOf: string;
  medianIdx?: number | null;
}) {
  const onCurve = legs.filter((l) => l.adjusted_probability != null).sort((a, b) => a.deadline.localeCompare(b.deadline));
  const state = hasCurve ? collecting(onCurve.length) : ({ status: 'collecting', have: 0, need: 2 } as const);
  if (state.status === 'collecting') {
    return (
      <ChartShell
        kind="timing-curve"
        field="timing-curve"
        summary=""
        state={state}
        collectingText={
          hasCurve
            ? `Collecting dates: ${state.have} of ${state.need} priced dates so far. The curve appears once there are ${state.need}.`
            : 'No timing curve: the dates are not proven to share one set of rules, so a later date may not include the earlier ones.'
        }
        plotted={0}
        table={{ caption: '', columns: [], rows: [] }}
      />
    );
  }

  const start = asOf < onCurve[0].deadline ? asOf : onCurve[0].deadline;
  const x0 = dayMs(start);
  const x1 = dayMs(onCurve[onCurve.length - 1].deadline);
  const xs = xScale(x0, x1);
  const winTo = new Map(windows.filter((w) => w.to).map((w) => [w.to as string, w]));
  const tail = windows.find((w) => w.to == null) ?? null;
  const vals = [
    ...onCurve.map((l) => l.adjusted_probability as number),
    ...windows.filter((w) => w.to != null).flatMap((w) => [w.probability, w.bounds?.high ?? 0]),
  ];
  const hi = Math.min(1, Math.max(0.05, ...vals) * 1.12);
  const ys = yScale(0, hi, TOP, BOT);
  const yt = linearTicks(0, hi, 4);
  const dig = tickDigits(yt, 100);
  const yLabels = yt.map((v) => ({ y: ys(v), text: fmtPct(v, { digits: dig, floor: false }) }));
  const xy = onCurve.map((l) => [xs(dayMs(l.deadline)), ys(l.adjusted_probability as number)] as [number, number]);
  const stepPts: [number, number][] = [[xs(x0), ys(0)], ...xy];

  const bars = onCurve.map((l, i) => {
    const w = winTo.get(l.deadline) ?? null;
    const fromMs = i === 0 ? x0 : dayMs(onCurve[i - 1].deadline);
    const a = xs(fromMs);
    const b = xs(dayMs(l.deadline));
    const pad = Math.min(6, (b - a) * 0.12);
    return { w, a: a + pad, b: b - pad, i };
  });
  const medianTo = medianIdx != null ? (windows[medianIdx]?.to ?? null) : null;

  const svg = (
    <>
      <path className="ck-grid" d={yt.map((v) => `M0,${u(ys(v))}H${VB_W}`).join('')} />
      {bars.map(({ w, a, b, i }) =>
        w ? (
          <g key={i} data-field="timing-window">
            <rect
              className="ck-fill is-soft"
              data-s="2"
              x={u(a)}
              y={u(ys(w.probability))}
              width={u(Math.max(1, b - a))}
              height={u(Math.max(0, BOT - ys(w.probability)))}
            />
            {w.to === medianTo && (
              <rect
                className="ck-ring-rect"
                data-field="timing-median"
                x={u(a)}
                y={u(ys(w.probability))}
                width={u(Math.max(1, b - a))}
                height={u(Math.max(0, BOT - ys(w.probability)))}
              />
            )}
            {w.bounds?.low != null && w.bounds?.high != null && (
              <path className="ck-whisker" data-s="ref" data-field="timing-bounds" d={`M${u((a + b) / 2)},${u(ys(w.bounds.low))}V${u(ys(w.bounds.high))}`} />
            )}
          </g>
        ) : null,
      )}
      <path className="ck-axis" d={`M0,${BOT}H${VB_W}`} />
      <path className="ck-line" data-s="1" data-n={onCurve.length} d={linePath(stepPts, true)} />
      <path className="ck-dots" data-s="1" d={dotsPath(xy)} />
    </>
  );

  const bText = (w: TimingWindow | null) => (w?.bounds?.low != null && w?.bounds?.high != null ? `${asPct(w.bounds.low)}–${asPct(w.bounds.high)}` : '—');
  const points: StepPoint[] = onCurve.map((l, i) => {
    const w = winTo.get(l.deadline) ?? null;
    return {
      x: xy[i][0] / VB_W,
      dots: [{ y: xy[i][1], s: 1 }, ...(w ? [{ y: ys(w.probability), s: 2 as const }] : [])],
      text: `By ${l.label}: ${asPct(l.adjusted_probability as number)}${w ? `; in the window ending then ${asPct(w.probability)} (quotes allow ${bText(w)})` : ''}`,
    };
  });
  const first = onCurve[0];
  const last = onCurve[onCurve.length - 1];
  const med = medianIdx != null ? windows[medianIdx] : null;
  const summary = sentence([
    `Chance it has happened by ${first.label}: ${asPct(first.adjusted_probability as number)}, rising to ${asPct(last.adjusted_probability as number)} by ${last.label}`,
    med ? `median window ${med.from ? fmtDayShort(med.from) : 'now'} to ${med.to ? fmtDayShort(med.to) : 'later or never'}` : null,
    tail ? `after the last date or never ${asPct(tail.probability)}` : null,
  ]);
  return (
    <ChartShell
      kind="timing-curve"
      field="timing-curve"
      title="Chance it happens by each date"
      legend={[
        { label: 'By this date', s: 1 },
        { label: 'In each window', s: 2, style: 'soft' },
        { label: 'Quotes allow', s: 'ref' },
        ...(medianTo ? [{ label: 'Median window', s: 2 as const, style: 'ring' as const }] : []),
      ]}
      summary={summary}
      state={state}
      height={H}
      padL={gutter(yLabels.map((l) => l.text))}
      padR={12}
      xLabels={[
        ...(start < first.deadline ? [{ f: 0, text: fmtDayShort(isoDay(x0)) }] : []),
        ...onCurve.map((l) => ({ f: xs(dayMs(l.deadline)) / VB_W, text: fmtDayShort(l.deadline) })),
      ]}
      yLabels={yLabels}
      svg={svg}
      points={points}
      stepLabel={`Timing curve, ${onCurve.length} dates`}
      plotted={onCurve.length}
      table={{
        caption: 'Chance by each date and in the window ending on it',
        columns: ['Date', 'By this date', 'In the window', 'Quotes allow'],
        rows: onCurve.map((l) => {
          const w = winTo.get(l.deadline) ?? null;
          return [l.label, asPct(l.adjusted_probability as number), w ? asPct(w.probability) : '—', bText(w)];
        }),
      }}
      note={tail ? `After ${last.label} or never: ${asPct(tail.probability)} (not drawn: it has no end date).` : undefined}
    />
  );
}
