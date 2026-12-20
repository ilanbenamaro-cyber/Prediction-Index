// components/charts/DistributionChart.tsx — a ladder's implied distribution on the chart kit (PR 5.2; replaces
// zones/DistributionSVG). Server component, two charts from the stored ladder (derived.markets):
//   • the cumulative curve, P(value > X) at each rung, with the 50% line and the implied median marked;
//   • the bucket chances (derived bucket_prob), one bar per bucket, the median's bucket ringed.
// x labels are the rungs' own stored labels, thinned to fit; no number is computed here except the "below the lowest
// rung" bucket, which is the complement of the first rung's adjusted chance (as the old chart showed it).
import type { LadderRow } from '@/components/zones/market-record';
import { fmtPct, fmtUnit, fmtUsd } from '@/lib/fmt.mjs';
import { ChartShell } from './ChartShell';
import type { StepPoint } from './ChartStepper';
import { VB_W, u, areaPath, collecting, fitAnchor, dotsPath, gutter, linePath, linearTicks, tickDigits, xScale, yScale } from './kit';
import { curveSummary, rankSummary, sentence } from './summary';

const H = 170;
const TOP = 8;
const BOT = H - 4;

/** A rung's tick text: its stored label without the leading ">"/"≥" (">$1.8T" → "$1.8T"). */
export const rungLabel = (label: string | undefined) => (label ?? '').replace(/^[>≥]\s*/, '');

const asPct1 = (v: number) => fmtPct(v, { digits: 1 });

function CdfChart({ markets, impliedMedian, unit }: { markets: LadderRow[]; impliedMedian: number | null; unit: string }) {
  const lo = markets[0].threshold;
  const hi = markets[markets.length - 1].threshold;
  const xs = xScale(lo, hi);
  const ys = yScale(0, 1, TOP, BOT);
  const xy = markets.map((m) => [xs(m.threshold), ys(m.prob)] as [number, number]);
  const yt = [0, 0.25, 0.5, 0.75, 1];
  const yLabels = yt.map((v) => ({ y: ys(v), text: fmtPct(v, { floor: false }) }));
  const medIn = impliedMedian != null && impliedMedian >= lo && impliedMedian <= hi;
  const medX = medIn ? xs(impliedMedian!) : null;
  const svg = (
    <>
      <path className="ck-grid" d={yt.map((v) => `M0,${u(ys(v))}H${VB_W}`).join('')} />
      <path className="ck-band" d={areaPath(xy.map(([x, y]) => ({ x, y0: ys(0), y1: y })))} />
      <path className="ck-ref" d={`M0,${u(ys(0.5))}H${VB_W}`} />
      {medX != null && <path className="ck-ref" data-field="cdf-median-marker" d={`M${u(medX)},${TOP}V${BOT}`} />}
      <path className="ck-line" data-s="1" data-n={markets.length} d={linePath(xy)} />
      <path className="ck-dots" data-s="1" d={dotsPath(xy)} />
      {medX != null && (
        <>
          <path className="ck-ring" d={dotsPath([[medX, ys(0.5)]])} />
          <path className="ck-dots" data-s="1" d={dotsPath([[medX, ys(0.5)]])} />
        </>
      )}
    </>
  );
  const points: StepPoint[] = markets.map((m) => ({
    x: xs(m.threshold) / VB_W,
    dots: [{ y: ys(m.prob), s: 1 }],
    text: `Above ${rungLabel(m.label)}: ${asPct1(m.prob)}${m.volume != null ? `, volume ${fmtUsd(m.volume, { digits: 0 })}` : ''}`,
  }));
  const medText = impliedMedian != null ? `median ${fmtUnit(impliedMedian, unit)}` : null;
  return (
    <ChartShell
      kind="distribution-cdf"
      field="cdf"
      title="Chance the value ends above each level"
      summary={curveSummary(
        'Chance the value ends above each level',
        markets.map((m) => ({ x: rungLabel(m.label), y: asPct1(m.prob) })),
        'falling to',
        [medText],
      )}
      state={{ status: 'ok' }}
      height={H}
      padL={gutter(yLabels.map((l) => l.text))}
      padR={12}
      xLabels={markets.map((m) => ({ f: xs(m.threshold) / VB_W, text: rungLabel(m.label) }))}
      yLabels={yLabels}
      marks={medX != null && medText ? [{ f: medX / VB_W, y: TOP + 8, text: medText, anchor: fitAnchor(medX / VB_W, 'start') }] : []}
      svg={svg}
      points={points}
      stepLabel={`Cumulative curve, ${markets.length} levels`}
      plotted={markets.length}
      table={{
        caption: 'Chance the value ends above each level',
        columns: ['Level', 'Chance above', 'Volume'],
        rows: markets.map((m) => [rungLabel(m.label), asPct1(m.prob), m.volume != null ? fmtUsd(m.volume, { digits: 0 }) : '—']),
      }}
    />
  );
}

interface Bucket {
  label: string;
  v: number;
  isMedian: boolean;
  vol: number | null;
}

/** The buckets the density chart plots: "<lowest" (complement of the first rung), then one per rung. */
export function bucketsOf(markets: LadderRow[], impliedMedian: number | null, unit: string): Bucket[] {
  const pfx = unit === '%' ? '' : '$';
  const out: Bucket[] = [
    {
      label: `<${pfx}${markets[0].threshold}${unit}`,
      v: Math.max(0, 1 - markets[0].adjusted_prob),
      isMedian: impliedMedian != null && impliedMedian < markets[0].threshold,
      vol: null,
    },
  ];
  markets.forEach((m, i) => {
    const next = markets[i + 1];
    out.push({
      label: next ? `${pfx}${m.threshold}–${next.threshold}${unit}` : `>${pfx}${m.threshold}${unit}`,
      v: m.bucket_prob,
      isMedian: impliedMedian != null && impliedMedian >= m.threshold && impliedMedian < (next?.threshold ?? Infinity),
      vol: m.volume ?? null,
    });
  });
  return out;
}

function DensityChart({ markets, impliedMedian, unit }: { markets: LadderRow[]; impliedMedian: number | null; unit: string }) {
  const bars = bucketsOf(markets, impliedMedian, unit);
  const maxV = Math.max(0.01, ...bars.map((b) => b.v));
  const ys = yScale(0, maxV, TOP, BOT);
  const bw = VB_W / bars.length;
  const yt = linearTicks(0, maxV, 3);
  const dig = tickDigits(yt, 100);
  const yLabels = yt.map((v) => ({ y: ys(v), text: fmtPct(v, { digits: dig, floor: false }) }));
  const cx = (i: number) => i * bw + bw / 2;
  const svg = (
    <>
      <path className="ck-grid" d={yt.map((v) => `M0,${u(ys(v))}H${VB_W}`).join('')} />
      {bars.map((b, i) => (
        <rect
          key={i}
          className={`ck-fill${b.isMedian ? '' : ' is-soft'}`}
          data-s="1"
          x={u(i * bw + bw * 0.14)}
          y={u(ys(b.v))}
          width={u(bw * 0.72)}
          height={u(Math.max(0, BOT - ys(b.v)))}
        />
      ))}
      {bars.map((b, i) =>
        b.isMedian ? (
          <rect
            key={`r${i}`}
            className="ck-ring-rect"
            data-field="density-median"
            x={u(i * bw + bw * 0.14)}
            y={u(ys(b.v))}
            width={u(bw * 0.72)}
            height={u(Math.max(0, BOT - ys(b.v)))}
          />
        ) : null,
      )}
      <path className="ck-axis" d={`M0,${BOT}H${VB_W}`} />
    </>
  );
  const ranked = [...bars].sort((a, b) => b.v - a.v);
  return (
    <ChartShell
      kind="distribution-density"
      field="density"
      title="Where the market expects it to land"
      legend={[
        { label: 'Chance in bucket', s: 1, style: 'soft' },
        { label: 'Median bucket', s: 1, style: 'ring' },
      ]}
      summary={sentence([
        rankSummary(
          ranked.map((b) => ({ label: b.label, value: asPct1(b.v) })),
          'bucket',
        ),
        bars.find((b) => b.isMedian) ? `the median falls in ${bars.find((b) => b.isMedian)!.label}` : null,
      ])}
      state={{ status: 'ok' }}
      height={H}
      padL={gutter(yLabels.map((l) => l.text))}
      padR={8}
      xLabels={bars.map((b, i) => ({ f: cx(i) / VB_W, text: b.label }))}
      yLabels={yLabels}
      svg={svg}
      points={bars.map((b, i) => ({
        x: cx(i) / VB_W,
        dots: [{ y: ys(b.v), s: 1 }],
        text: `${b.label}: ${asPct1(b.v)}${b.isMedian ? ' (median bucket)' : ''}${b.vol != null ? `, volume ${fmtUsd(b.vol, { digits: 0 })}` : ''}`,
      }))}
      stepLabel={`Bucket chances, ${bars.length} buckets`}
      plotted={bars.length}
      table={{
        caption: 'Chance the value lands in each bucket',
        columns: ['Bucket', 'Chance', 'Volume'],
        rows: bars.map((b) => [`${b.label}${b.isMedian ? ' (median)' : ''}`, asPct1(b.v), b.vol != null ? fmtUsd(b.vol, { digits: 0 }) : '—']),
      }}
    />
  );
}

export function DistributionChart({ markets, impliedMedian, unit }: { markets: LadderRow[] | undefined; impliedMedian: number | null; unit: string }) {
  const state = collecting(markets?.length ?? 0);
  if (state.status === 'collecting' || !markets) {
    return (
      <div className="ck-collecting" data-chart="distribution" data-status="collecting" data-field="distribution-empty">
        No distribution yet: a ladder needs at least two priced levels.
      </div>
    );
  }
  return (
    <div className="ck-pair" data-field="distribution">
      <div className="dist-panel">
        <CdfChart markets={markets} impliedMedian={impliedMedian} unit={unit} />
      </div>
      <div className="dist-panel">
        <DensityChart markets={markets} impliedMedian={impliedMedian} unit={unit} />
      </div>
    </div>
  );
}
