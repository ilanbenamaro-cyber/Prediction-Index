// components/charts/TouchLadderChart.tsx — a directional-touch market on the chart kit (PR 5.2; replaces the range bar
// in zones/TouchDetailView). Server component. x = price level, y = chance of touching it: the HIGH side ("hits ≥ X")
// and the LOW side ("hits ≤ X") as two series from the stored touch series, with the implied range (the stored 50%
// crossings) shaded behind them and its bounds marked. The axis is scoped to the range plus two quoted levels beyond
// each bound (deep tails keep a few % for ever and would squeeze the signal), so far levels stay in the table on the
// page, not on the chart. Bound direction comes from lib/touch-rangebar.mjs resolveBound, as before: a bound beyond
// the quoted strikes is drawn dashed at the ladder's edge and explained in a note.
import type { TouchPoint } from '@/components/zones/market-record';
import { resolveBound } from '@/lib/touch-rangebar.mjs';
import { fmtPct } from '@/lib/fmt.mjs';
import { ChartShell } from './ChartShell';
import type { StepPoint } from './ChartStepper';
import { VB_W, u, collecting, fitAnchor, dotsPath, gutter, linePath, linearTicks, xScale, yScale } from './kit';
import { sentence } from './summary';

const H = 170;
const TOP = 22;
const BOT = H - 4;
const CONTEXT = 2;

export interface TouchRange {
  low: number | null;
  high: number | null;
  lowLabel: string;
  highLabel: string;
}

/** The scoped axis domain: the resolved range plus CONTEXT quoted levels beyond each bound, with a 12% margin. */
export function touchDomain(levels: number[], lo: number | null, hi: number | null): [number, number] {
  const all = [...new Set(levels)].sort((a, b) => a - b);
  const rHi = hi ?? all[all.length - 1] ?? 1;
  const rLo = lo ?? all[0] ?? 0;
  const vals = [rLo, rHi, ...all.filter((l) => l > rHi).slice(0, CONTEXT), ...all.filter((l) => l < rLo).slice(-CONTEXT)];
  let a = Math.min(...vals);
  let b = Math.max(...vals);
  const m = (b - a || Math.abs(b) || 1) * 0.12;
  a = Math.max(0, a - m);
  b = b + m;
  return [a, b];
}

export function TouchLadderChart({ highPts, lowPts, range, unit }: { highPts: TouchPoint[]; lowPts: TouchPoint[]; range: TouchRange; unit: string }) {
  const hiS = [...highPts].sort((a, b) => a.level - b.level);
  const loS = [...lowPts].sort((a, b) => a.level - b.level);
  const levels = [...hiS, ...loS].map((p) => p.level);
  const state = collecting(new Set(levels).size);
  const pfx = unit === '%' ? '' : '$';
  const lvl = (v: number) => `${pfx}${Number(v.toPrecision(6))}${unit}`;
  if (state.status === 'collecting') {
    return (
      <ChartShell
        kind="touch-ladder"
        field="range-bar"
        summary=""
        state={state}
        collectingText="Not enough quoted levels for a touch chart yet: it needs two or more."
        plotted={0}
        table={{ caption: '', columns: [], rows: [] }}
      />
    );
  }

  const loRes = resolveBound(range.low, loS, 'low');
  const hiRes = resolveBound(range.high, hiS, 'high');
  const [dMin, dMax] = touchDomain(levels, loRes.value, hiRes.value);
  const xs = xScale(dMin, dMax);
  const ys = yScale(0, 1, TOP, BOT);
  const inDom = (p: TouchPoint) => p.level >= dMin && p.level <= dMax;
  const hiP = hiS.filter(inDom);
  const loP = loS.filter(inDom);
  const bandL = loRes.extend ? 0 : xs(Math.max(dMin, loRes.value ?? dMin));
  const bandR = hiRes.extend ? VB_W : xs(Math.min(dMax, hiRes.value ?? dMax));
  const yt = [0, 0.5, 1];
  const yLabels = yt.map((v) => ({ y: ys(v), text: fmtPct(v, { floor: false }) }));
  const xy = (pts: TouchPoint[]) => pts.map((p) => [xs(p.level), ys(p.prob)] as [number, number]);
  const bound = (x: number, unresolved: boolean, field: string) => (
    <path className={unresolved ? 'ck-ref' : 'ck-bound'} data-field={field} d={`M${u(x)},${TOP - 14}V${BOT}`} />
  );
  const svg = (
    <>
      <path className="ck-grid" d={yt.map((v) => `M0,${u(ys(v))}H${VB_W}`).join('')} />
      <rect className="ck-band" data-field="touch-range-band" x={u(bandL)} y={TOP} width={u(Math.max(2, bandR - bandL))} height={BOT - TOP} />
      {!loRes.extend && range.low != null && bound(bandL, false, 'range-lo')}
      {!hiRes.extend && range.high != null && bound(bandR, false, 'range-hi')}
      {loRes.unresolved && bound(bandL, true, 'range-lo-unresolved')}
      {hiRes.unresolved && bound(bandR, true, 'range-hi-unresolved')}
      {hiP.length > 0 && (
        <>
          <path className="ck-line" data-s="1" data-n={hiP.length} d={linePath(xy(hiP))} />
          <path className="ck-dots" data-s="1" d={dotsPath(xy(hiP))} />
        </>
      )}
      {loP.length > 0 && (
        <>
          <path className="ck-line" data-s="2" data-n={loP.length} d={linePath(xy(loP))} />
          <path className="ck-dots" data-s="2" d={dotsPath(xy(loP))} />
        </>
      )}
    </>
  );
  const plottedLevels = [...new Set([...hiP, ...loP].map((p) => p.level))].sort((a, b) => a - b);
  const hiAt = (l: number) => hiP.find((p) => p.level === l);
  const loAt = (l: number) => loP.find((p) => p.level === l);
  const touchText = (p?: TouchPoint) => (p ? fmtPct(p.prob) : '—');
  const points: StepPoint[] = plottedLevels.map((l) => ({
    x: xs(l) / VB_W,
    dots: [...(hiAt(l) ? [{ y: ys(hiAt(l)!.prob), s: 1 as const }] : []), ...(loAt(l) ? [{ y: ys(loAt(l)!.prob), s: 2 as const }] : [])],
    text: `${lvl(l)}: ${[hiAt(l) ? `hit high ${touchText(hiAt(l))}` : null, loAt(l) ? `hit low ${touchText(loAt(l))}` : null].filter(Boolean).join(', ')}`,
  }));
  const loF = bandL / VB_W;
  const hiF = bandR / VB_W;
  const narrow = hiF - loF < 0.3;
  const marks = [
    { f: loF, y: 8, text: range.lowLabel, anchor: fitAnchor(loF, narrow ? 'end' : 'start') },
    { f: hiF, y: 8, text: range.highLabel, anchor: fitAnchor(hiF, narrow ? 'start' : 'end') },
  ];
  const captions: string[] = [];
  if (loRes.unresolved) captions.push(`Lower bound unresolved: no quoted strike is low enough to price a 50% floor; it sits ${range.lowLabel} (dashed edge).`);
  if (hiRes.unresolved) captions.push(`Upper bound unresolved: no quoted strike is high enough to price a 50% cap; it sits ${range.highLabel} (dashed edge).`);
  const summary = sentence([
    `Implied range ${range.lowLabel} to ${range.highLabel}`,
    hiP.length
      ? `chance of hitting high falls from ${touchText(hiP[0])} at ${lvl(hiP[0].level)} to ${touchText(hiP[hiP.length - 1])} at ${lvl(hiP[hiP.length - 1].level)}`
      : null,
    loP.length
      ? `chance of hitting low rises from ${touchText(loP[0])} at ${lvl(loP[0].level)} to ${touchText(loP[loP.length - 1])} at ${lvl(loP[loP.length - 1].level)}`
      : null,
  ]);
  return (
    <ChartShell
      kind="touch-ladder"
      field="range-bar"
      title="Chance of touching each price"
      legend={[
        { label: 'Hits high (≥ level)', s: 1 },
        { label: 'Hits low (≤ level)', s: 2 },
        { label: 'Implied range', s: 1, style: 'band' },
      ]}
      summary={summary}
      state={state}
      height={H}
      padL={gutter(yLabels.map((l) => l.text))}
      padR={12}
      xLabels={linearTicks(dMin, dMax, 6).map((t) => ({ f: xs(t) / VB_W, text: lvl(t) }))}
      yLabels={yLabels}
      marks={marks}
      svg={svg}
      points={points}
      stepLabel={`Touch chances, ${plottedLevels.length} levels`}
      plotted={plottedLevels.length}
      table={{
        caption: 'Chance of touching each quoted price (levels on the chart)',
        columns: ['Level', 'Hits high (≥)', 'Hits low (≤)'],
        rows: plottedLevels.map((l) => [lvl(l), touchText(hiAt(l)), touchText(loAt(l))]),
      }}
      note={captions.length ? <span data-field="range-unresolved-note">{captions.join(' ')}</span> : undefined}
    />
  );
}
