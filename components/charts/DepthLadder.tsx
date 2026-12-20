// components/charts/DepthLadder.tsx — one leg's order book as walked for a fill, on the chart kit (PR 5.2; wired into
// the drawer and the edge page by a later PR). Server component. x = shares, y = price: the stored ask levels the
// detector walked (edge.booksUsed[leg], price and size per level) drawn as cumulative-size steps, so each step's width
// is that level's size and its height its price; a reference line marks the stored fill (edge.shares). The running
// share total is the only arithmetic here (it is what "cumulative" means); prices and sizes are the stored levels.
import { fmtCents, fmtShares } from '@/lib/fmt.mjs';
import { ChartShell } from './ChartShell';
import type { StepPoint } from './ChartStepper';
import { VB_W, u, collecting, fitAnchor, gutter, linePath, linearTicks, tickDigits, valueDomain, xScale, yScale } from './kit';
import { sentence } from './summary';

const H = 150;
const TOP = 22;
const BOT = H - 6;

export interface BookLevel {
  price: number;
  size: number;
}

export function DepthLadder({ title, levels, fill }: { title: string; levels: BookLevel[]; fill: number | null }) {
  const lv = [...levels].sort((a, b) => a.price - b.price);
  const state = collecting(lv.length, 1);
  if (state.status === 'collecting') {
    return (
      <ChartShell
        kind="depth-ladder"
        field="depth-ladder"
        title={title}
        summary=""
        state={state}
        collectingText="No book levels stored for this leg."
        plotted={0}
        table={{ caption: '', columns: [], rows: [] }}
      />
    );
  }
  const cum: number[] = [];
  lv.reduce((s, l, i) => (cum[i] = s + l.size), 0);
  const total = cum[cum.length - 1];
  const xMax = Math.max(total, fill ?? 0);
  const xs = xScale(0, xMax);
  const dom = valueDomain(lv.map((l) => l.price));
  const ys = yScale(dom.lo, dom.hi, TOP, BOT);
  // stepAfter through (0, p1), (c1, p2) … (c[n-1], pn), (cn, pn): each level spans its own size at its own price
  const steps: [number, number][] = [
    [xs(0), ys(lv[0].price)],
    ...lv.map((l, i) => [xs(cum[i]), ys(lv[Math.min(i + 1, lv.length - 1)].price)] as [number, number]),
  ];
  const yt = linearTicks(dom.lo, dom.hi, 3);
  const dig = tickDigits(yt, 100);
  const yLabels = yt.map((v) => ({ y: ys(v), text: fmtCents(v, { digits: Math.max(1, dig) }) }));
  const fillX = fill != null ? xs(fill) : null;
  const svg = (
    <>
      <path className="ck-grid" d={yt.map((v) => `M0,${u(ys(v))}H${VB_W}`).join('')} />
      <path className="ck-line" data-s="1" data-n={lv.length} d={linePath(steps, true)} />
      {fillX != null && <path className="ck-ref" data-field="depth-fill" d={`M${u(fillX)},${TOP - 14}V${BOT}`} />}
      <path className="ck-axis" d={`M0,${BOT}H${VB_W}`} />
    </>
  );
  const points: StepPoint[] = lv.map((l, i) => {
    const mid = ((i === 0 ? 0 : cum[i - 1]) + cum[i]) / 2;
    return {
      x: xs(mid) / VB_W,
      dots: [{ y: ys(l.price), s: 1 }],
      text: `Level ${i + 1}: ${fmtShares(l.size)} shares at ${fmtCents(l.price)}; ${fmtShares(cum[i])} shares to here`,
    };
  });
  return (
    <ChartShell
      kind="depth-ladder"
      field="depth-ladder"
      title={title}
      summary={sentence([
        `${title}: ${fmtShares(total)} shares across ${lv.length} level${lv.length === 1 ? '' : 's'} from ${fmtCents(lv[0].price)} to ${fmtCents(lv[lv.length - 1].price)}`,
        fill != null ? `fill ${fmtShares(fill)} shares` : null,
      ])}
      state={state}
      height={H}
      padL={gutter(yLabels.map((l) => l.text))}
      padR={12}
      xLabels={linearTicks(0, xMax, 5).map((t) => ({ f: xs(t) / VB_W, text: fmtShares(t) }))}
      yLabels={yLabels}
      marks={fillX != null ? [{ f: fillX / VB_W, y: 8, text: `fill ${fmtShares(fill)} sh`, anchor: fitAnchor(fillX / VB_W, 'end') }] : []}
      svg={svg}
      points={points}
      stepLabel={`${title}, ${lv.length} levels`}
      plotted={lv.length}
      table={{
        caption: `${title}: book levels walked`,
        columns: ['Level', 'Price', 'Shares', 'Shares to here'],
        rows: lv.map((l, i) => [String(i + 1), fmtCents(l.price), fmtShares(l.size), fmtShares(cum[i])]),
      }}
    />
  );
}
