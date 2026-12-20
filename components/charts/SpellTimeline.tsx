// components/charts/SpellTimeline.tsx — when an edge was open over the last days, on the chart kit (PR 5.2; wired into
// the drawer, the edge page and the landing page by later PRs). Server component. x = time across the window; each
// bar is one stored open spell (opened → closed, or → the window's end while still open), its height the net per
// share stored for that spell. Stretches with no scan (stored gaps) are outlined as gaps, so "closed" and "not
// looked at" never read the same. The open spell is ringed. A spell's `gaps` (scans it missed inside the close grace,
// PR 2.1: missing for up to 2 scans does not close it) are counted, not timed, so they are written above the bar and
// in the table rather than drawn at a position nobody stored.
import { fmtCents, fmtDateTime, fmtDayShort } from '@/lib/fmt.mjs';
import { ChartShell } from './ChartShell';
import type { StepPoint } from './ChartStepper';
import { VB_W, u, collecting, dayTicks, gutter, isoDay, linearTicks, tickDigits, xScale, yScale } from './kit';
import { sentence } from './summary';

const H = 120;
const TOP = 8;
const BOT = H - 4;

export interface Spell {
  openedAt: string;
  /** null while the spell is still open. */
  closedAt: string | null;
  netPerShare: number;
  /** Scans the spell missed without closing (close grace); null or 0 when none or not recorded. */
  gaps?: number | null;
}

const gapWord = (n: number) => `${n} gap${n === 1 ? '' : 's'}`;

const net = (v: number) => fmtCents(v, { digits: 2 });

export function SpellTimeline({ from, to, spells, gaps = [] }: { from: string; to: string; spells: Spell[]; gaps?: { from: string; to: string }[] }) {
  const t0 = Date.parse(from);
  const t1 = Date.parse(to);
  const inWin = spells
    .filter((s) => Date.parse(s.openedAt) < t1 && (s.closedAt == null || Date.parse(s.closedAt) > t0))
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt));
  const state = collecting(inWin.length, 1);
  const days = Math.round((t1 - t0) / 86_400_000);
  if (state.status === 'collecting') {
    return (
      <ChartShell
        kind="spell-timeline"
        field="spell-timeline"
        summary=""
        state={state}
        collectingText={`Not seen open in the last ${days} days.`}
        plotted={0}
        table={{ caption: '', columns: [], rows: [] }}
      />
    );
  }
  const xs = xScale(t0, t1);
  const hi = Math.max(...inWin.map((s) => s.netPerShare), 0) * 1.15 || 0.01;
  const ys = yScale(0, hi, TOP, BOT);
  const yt = linearTicks(0, hi, 3);
  const dig = tickDigits(yt, 100);
  const yLabels = yt.map((v) => ({ y: ys(v), text: fmtCents(v, { digits: Math.max(1, dig) }) }));
  const span = (s: Spell) => {
    const a = xs(Math.max(t0, Date.parse(s.openedAt)));
    const b = xs(Math.min(t1, s.closedAt ? Date.parse(s.closedAt) : t1));
    return { a, w: Math.max(2, b - a) };
  };
  const svg = (
    <>
      <path className="ck-grid" d={yt.map((v) => `M0,${u(ys(v))}H${VB_W}`).join('')} />
      {gaps.map((g, i) => {
        const a = xs(Math.max(t0, Date.parse(g.from)));
        const b = xs(Math.min(t1, Date.parse(g.to)));
        return <rect key={`g${i}`} className="ck-gap" data-field="spell-gap" x={u(a)} y={TOP} width={u(Math.max(2, b - a))} height={BOT - TOP} />;
      })}
      {inWin.map((s, i) => {
        const { a, w } = span(s);
        return (
          <g key={i}>
            <rect
              className={`ck-fill${s.closedAt ? ' is-soft' : ''}`}
              data-s="1"
              x={u(a)}
              y={u(ys(s.netPerShare))}
              width={u(w)}
              height={u(Math.max(0, BOT - ys(s.netPerShare)))}
            />
            {!s.closedAt && (
              <rect
                className="ck-ring-rect"
                data-field="spell-open"
                x={u(a)}
                y={u(ys(s.netPerShare))}
                width={u(w)}
                height={u(Math.max(0, BOT - ys(s.netPerShare)))}
              />
            )}
          </g>
        );
      })}
      <path className="ck-axis" d={`M0,${BOT}H${VB_W}`} />
    </>
  );
  const when = (iso: string | null) => (iso ? fmtDateTime(iso) : 'still open');
  const points: StepPoint[] = inWin.map((s) => {
    const { a, w } = span(s);
    return {
      x: (a + w / 2) / VB_W,
      dots: [{ y: ys(s.netPerShare), s: 1 }],
      text: `Open ${when(s.openedAt)} to ${when(s.closedAt)}: net ${net(s.netPerShare)} per share${(s.gaps ?? 0) > 0 ? `, ${gapWord(s.gaps!)} (missed up to 2 scans, still open)` : ''}`,
    };
  });
  const open = inWin.find((s) => !s.closedAt);
  const gapped = inWin.filter((s) => (s.gaps ?? 0) > 0);
  const gapMarks = gapped.map((s) => {
    const { a, w } = span(s);
    const f = (a + w / 2) / VB_W;
    return {
      f,
      y: Math.max(TOP + 6, ys(s.netPerShare) - 4),
      text: gapWord(s.gaps!),
      anchor: (f > 0.8 ? 'end' : f < 0.2 ? 'start' : 'middle') as 'end' | 'start' | 'middle',
    };
  });
  return (
    <ChartShell
      kind="spell-timeline"
      field="spell-timeline"
      title={`When it was open, last ${days} days`}
      legend={[
        { label: 'Open spell (height: net per share)', s: 1, style: 'soft' },
        { label: 'Open now', s: 1, style: 'ring' },
        ...(gaps.length ? [{ label: 'No scan', s: 'ref' as const, style: 'dash' as const }] : []),
      ]}
      summary={sentence([
        `Open ${inWin.length} time${inWin.length === 1 ? '' : 's'} in the last ${days} days`,
        open ? `open now since ${fmtDateTime(open.openedAt)} at ${net(open.netPerShare)} per share` : 'closed now',
        gaps.length ? `${gaps.length} stretch${gaps.length === 1 ? '' : 'es'} with no scan` : null,
        gapped.length ? `${gapWord(gapped.reduce((t, s) => t + (s.gaps ?? 0), 0))} inside the close grace` : null,
      ])}
      state={state}
      height={H}
      padL={gutter(yLabels.map((l) => l.text))}
      padR={12}
      xLabels={dayTicks(t0, t1, 7).map((t) => ({ f: xs(t) / VB_W, text: fmtDayShort(isoDay(t)) }))}
      yLabels={yLabels}
      marks={gapMarks}
      svg={svg}
      points={points}
      stepLabel={`Open spells, ${inWin.length}`}
      plotted={inWin.length}
      table={{
        caption: `Open spells in the last ${days} days`,
        columns: gapped.length ? ['Opened', 'Closed', 'Net per share', 'Gaps'] : ['Opened', 'Closed', 'Net per share'],
        rows: inWin.map((s) => {
          const row = [fmtDateTime(s.openedAt), when(s.closedAt), net(s.netPerShare)];
          return gapped.length ? [...row, (s.gaps ?? 0) > 0 ? gapWord(s.gaps!) : '—'] : row;
        }),
      }}
      note={gapped.length ? 'A gap is a scan or two where the edge was missing and then came back: it does not close the spell.' : undefined}
    />
  );
}
