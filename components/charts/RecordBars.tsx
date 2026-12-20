// components/charts/RecordBars.tsx — the track record's scored signals per month, on the chart kit (PR 5.2; wired into
// /track-record by a later PR). Server component. Guaranteed and statistical are two separate panels, each its own
// chart, never summed into one (O4). Each month's bar is the stored count scored that month; its solid part is the
// stored count that met its promise or won, the lighter rest the others. Both panels use the kit's series colour,
// not the kind colours (charts never use --g/--s/--neg).
import { ChartShell } from './ChartShell';
import type { StepPoint } from './ChartStepper';
import { VB_W, u, collecting, gutter, linearTicks, yScale } from './kit';
import { sentence } from './summary';

const H = 130;
const TOP = 8;
const BOT = H - 4;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface RecordMonth {
  /** 'YYYY-MM' */
  month: string;
  scored: number;
  /** Of those scored, how many met their promise (guaranteed) or won (statistical). */
  hits: number;
}
export interface RecordPanel {
  key: 'guaranteed' | 'statistical';
  title: string;
  hitLabel: string;
  months: RecordMonth[];
  /** Kit series colour (default 1). The track record gives each panel its own series so the two panels never share
   *  a colour (PR 5.7); still never a kind colour. */
  s?: 1 | 2 | 3;
}

/** 'YYYY-MM' → "Nov 2026". */
export function monthLabel(m: string): string {
  const [y, mo] = m.split('-');
  return `${MONTHS[Number(mo) - 1] ?? mo} ${y}`;
}

/** One panel's chart (the track record renders each inside its own kind panel). */
export function RecordBarsPanel({ p }: { p: RecordPanel }) {
  const sk = p.s ?? 1;
  const months = [...p.months].sort((a, b) => a.month.localeCompare(b.month));
  const state = collecting(months.length, 1);
  if (state.status === 'collecting') {
    return (
      <ChartShell
        kind="record-bars"
        field={`record-bars-${p.key}`}
        title={p.title}
        summary=""
        state={state}
        collectingText="Nothing scored yet."
        plotted={0}
        table={{ caption: '', columns: [], rows: [] }}
      />
    );
  }
  const max = Math.max(1, ...months.map((m) => m.scored));
  const ys = yScale(0, max, TOP, BOT);
  const yt = linearTicks(0, max, 3).filter((v) => Number.isInteger(v));
  const yLabels = yt.map((v) => ({ y: ys(v), text: String(v) }));
  const bw = VB_W / months.length;
  const cx = (i: number) => i * bw + bw / 2;
  const barW = Math.min(bw * 0.64, 140);
  const rect = (i: number, top: number, bottom: number, cls: string) => (
    <rect className={cls} data-s={String(sk)} x={u(cx(i) - barW / 2)} y={u(top)} width={u(barW)} height={u(Math.max(0, bottom - top))} />
  );
  const svg = (
    <>
      <path className="ck-grid" d={yt.map((v) => `M0,${u(ys(v))}H${VB_W}`).join('')} />
      {months.map((m, i) => (
        <g key={m.month}>
          {rect(i, ys(m.scored), ys(m.hits), 'ck-fill is-soft')}
          {rect(i, ys(m.hits), ys(0), 'ck-fill')}
        </g>
      ))}
      <path className="ck-axis" d={`M0,${BOT}H${VB_W}`} />
    </>
  );
  const points: StepPoint[] = months.map((m, i) => ({
    x: cx(i) / VB_W,
    dots: [{ y: ys(m.scored), s: sk }],
    text: `${monthLabel(m.month)}: ${m.scored} scored, ${m.hits} ${p.hitLabel.toLowerCase()}`,
  }));
  const total = months.reduce((s, m) => s + m.scored, 0);
  return (
    <ChartShell
      kind="record-bars"
      field={`record-bars-${p.key}`}
      title={p.title}
      legend={[
        { label: p.hitLabel, s: sk, style: 'bar' },
        { label: 'Other scored', s: sk, style: 'soft' },
      ]}
      summary={sentence([
        `${p.title}: ${total} scored over ${months.length} month${months.length === 1 ? '' : 's'}`,
        ...months.slice(-3).map((m) => `${monthLabel(m.month)} ${m.hits} of ${m.scored}`),
      ])}
      state={state}
      height={H}
      padL={gutter(
        yLabels.map((l) => l.text),
        24,
      )}
      padR={8}
      xLabels={months.map((m, i) => ({ f: cx(i) / VB_W, text: monthLabel(m.month) }))}
      yLabels={yLabels}
      svg={svg}
      points={points}
      stepLabel={`${p.title}, ${months.length} months`}
      plotted={months.length}
      table={{
        caption: `${p.title}: scored per month`,
        columns: ['Month', 'Scored', p.hitLabel],
        rows: months.map((m) => [monthLabel(m.month), String(m.scored), String(m.hits)]),
      }}
    />
  );
}

export function RecordBars({ panels }: { panels: RecordPanel[] }) {
  return (
    <div className="ck-pair" data-field="record-bars">
      {panels.map((p) => (
        <div key={p.key} className="dist-panel">
          <RecordBarsPanel p={p} />
        </div>
      ))}
    </div>
  );
}
