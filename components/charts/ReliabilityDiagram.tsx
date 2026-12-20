// components/charts/ReliabilityDiagram.tsx — calibration bins against price, on the chart kit (PR 5.2; wired into the
// calibration page and the track record by later PRs). Server component. x = price (what the market charged), y =
// how often that price band actually resolved: each stored bin is a dot at its stored rate with its stored interval
// as a whisker. The dashed diagonal is "resolved exactly as priced". The ask being judged sits on the diagonal as a
// ringed dot, so "the ask is below the interval" is visible as the ring under the whisker. Both axes share one
// domain, fitted to the data, so the diagonal stays a true 45°.
import { fmtPct, fmtRate } from '@/lib/fmt.mjs';
import { ChartShell } from './ChartShell';
import type { StepPoint } from './ChartStepper';
import { VB_W, u, collecting, dotsPath, gutter, linearTicks, tickDigits, xScale, yScale } from './kit';
import { sentence } from './summary';

const H = 220;
const TOP = 10;
const BOT = H - 6;

export interface ReliabilityBin {
  label: string;
  /** The price this bin is plotted at (the band's mean ask). */
  price: number;
  rate: number;
  lo: number;
  hi: number;
  n: number;
}

/** One domain for both axes covering every price, interval and the ask, padded, inside [0, 1]. */
export function reliabilityDomain(bins: ReliabilityBin[], ask: number | null): [number, number] {
  const v = [...bins.flatMap((b) => [b.price, b.lo, b.hi]), ...(ask != null ? [ask] : [])];
  const mn = Math.min(...v);
  const mx = Math.max(...v);
  const pad = Math.max(0.02, (mx - mn) * 0.1);
  return [Math.max(0, mn - pad), Math.min(1, mx + pad)];
}

export function ReliabilityDiagram({
  bins,
  ask = null,
  askLabel = 'Ask',
  s = 1,
  title = 'Priced versus resolved',
  note = 'x: the price paid. y: how often that price band resolved. On the dashed line a price was exactly right.',
  collectingText = 'No live calibration bins yet: a band needs enough resolved markets before it is drawn.',
}: {
  bins: ReliabilityBin[];
  ask?: number | null;
  askLabel?: string;
  /** Kit series colour of the dots and whiskers (default 1; never a kind colour). */
  s?: 1 | 2 | 3;
  title?: string;
  note?: string;
  collectingText?: string;
}) {
  const ds = String(s);
  const bs = [...bins].sort((a, b) => a.price - b.price);
  const state = collecting(bs.length, 1);
  if (state.status === 'collecting') {
    return (
      <ChartShell
        kind="reliability"
        field="reliability"
        summary=""
        state={state}
        collectingText={collectingText}
        plotted={0}
        table={{ caption: '', columns: [], rows: [] }}
      />
    );
  }
  const [lo, hi] = reliabilityDomain(bs, ask);
  const xs = xScale(lo, hi);
  const ys = yScale(lo, hi, TOP, BOT);
  const ticks = linearTicks(lo, hi, 4);
  const dig = tickDigits(ticks, 100);
  const tick = (v: number) => fmtPct(v, { digits: dig, floor: false });
  const yLabels = ticks.map((v) => ({ y: ys(v), text: tick(v) }));
  const svg = (
    <>
      <path className="ck-grid" d={ticks.map((v) => `M0,${u(ys(v))}H${VB_W}`).join('')} />
      <path className="ck-ref" data-field="reliability-diagonal" d={`M${u(xs(lo))},${u(ys(lo))}L${u(xs(hi))},${u(ys(hi))}`} />
      {bs.map((b, i) => (
        <path key={i} className="ck-whisker" data-s={ds} d={`M${u(xs(b.price))},${u(ys(b.lo))}V${u(ys(b.hi))}`} />
      ))}
      <path className="ck-dots" data-s={ds} data-n={bs.length} d={dotsPath(bs.map((b) => [xs(b.price), ys(b.rate)]))} />
      {ask != null && (
        <g data-field="reliability-ask">
          <path className="ck-ring" d={dotsPath([[xs(ask), ys(ask)]])} />
          <path className="ck-dots" data-s={ds} d={dotsPath([[xs(ask), ys(ask)]])} />
        </g>
      )}
    </>
  );
  const points: StepPoint[] = bs.map((b) => ({
    x: xs(b.price) / VB_W,
    dots: [{ y: ys(b.rate), s }],
    text: `${b.label}: priced ${fmtRate(b.price)}, resolved ${fmtRate(b.rate)} (95% interval ${fmtRate(b.lo)}–${fmtRate(b.hi)}, n ${b.n})`,
  }));
  const askBin = ask != null ? bs.reduce((best, b) => (Math.abs(b.price - ask) < Math.abs(best.price - ask) ? b : best), bs[0]) : null;
  const where = askBin && ask != null ? (ask < askBin.lo ? 'below' : ask > askBin.hi ? 'above' : 'inside') : null;
  return (
    <ChartShell
      kind="reliability"
      field="reliability"
      title={title}
      legend={[
        { label: 'Resolved rate, 95% interval', s, style: 'dot' },
        { label: 'Resolved as priced', s: 'ref', style: 'dash' },
        ...(ask != null ? [{ label: askLabel, s, style: 'ring' as const }] : []),
      ]}
      summary={sentence([
        bs.length === 1
          ? `1 calibration bin at ${fmtRate(bs[0].price)}`
          : `${bs.length} calibration bins from ${fmtRate(bs[0].price)} to ${fmtRate(bs[bs.length - 1].price)}`,
        ...bs.slice(0, 3).map((b) => `${b.label} priced ${fmtRate(b.price)} resolved ${fmtRate(b.rate)}`),
        ask != null && askBin
          ? `${askLabel.toLowerCase()} ${fmtRate(ask)} is ${where} the ${askBin.label} interval ${fmtRate(askBin.lo)}–${fmtRate(askBin.hi)}`
          : null,
      ])}
      state={state}
      height={H}
      padL={gutter(yLabels.map((l) => l.text))}
      padR={12}
      xLabels={ticks.map((v) => ({ f: xs(v) / VB_W, text: tick(v) }))}
      yLabels={yLabels}
      marks={
        ask != null
          ? [{ f: xs(ask) / VB_W, y: Math.max(TOP + 8, ys(ask) - 14), text: `${askLabel} ${fmtRate(ask)}`, anchor: xs(ask) / VB_W > 0.6 ? 'end' : 'start' }]
          : []
      }
      svg={svg}
      points={points}
      stepLabel={`Calibration bins, ${bs.length}`}
      plotted={bs.length}
      table={{
        caption: 'Calibration bins: price charged against how often it resolved',
        columns: ['Bin', 'Priced', 'Resolved', '95% interval', 'n'],
        rows: bs.map((b) => [b.label, fmtRate(b.price), fmtRate(b.rate), `${fmtRate(b.lo)}–${fmtRate(b.hi)}`, String(b.n)]),
      }}
      note={note}
    />
  );
}
