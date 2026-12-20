// components/charts/CategoricalBars.tsx — a categorical market's outcomes on the chart kit (PR 5.2; replaces
// zones/CategoricalOutcomeBars). Server component. One horizontal bar per outcome, longest first, length ∝ its stored
// probability on a scale fixed to the leader; the leader is ringed (a highlight, never a kind colour). Bars are HTML,
// so labels and values are real text at the type scale. The top ten always show; the rest open from a native
// <details> ("N more outcomes"), so expanding needs no JavaScript. A one-sided quote reads as its bound (R8).
import type { CategoricalOutcome } from '@/components/zones/market-record';
import { boundText } from '@/lib/bounds-format.mjs';
import { fmtPct, fmtUsd } from '@/lib/fmt.mjs';
import { ChartShell } from './ChartShell';
import type { StepPoint } from './ChartStepper';
import { atF, collecting } from './kit';
import { rankSummary } from './summary';

export const MAX_BARS = 10;
const ROW = 28;

export function outcomeValue(o: CategoricalOutcome): string {
  return o.bound_only ? (boundText(o.bound_only, o.raw_probability ?? o.probability) ?? '—') : fmtPct(o.probability, { digits: 1 });
}

function Row({ o, max, lead }: { o: CategoricalOutcome; max: number; lead: boolean }) {
  const w = Math.max(0, Math.min(1, (o.probability ?? 0) / max));
  return (
    <li className={`ck-bar-row${lead ? ' is-lead' : ''}`} style={{ height: `${ROW}px` }}>
      <span className="ck-bar-label" title={o.label}>
        {o.label}
      </span>
      <span className="ck-bar-track">
        <span className="ck-bar" data-s="1" style={atF(w)} />
      </span>
      <span className="ck-bar-val">{outcomeValue(o)}</span>
    </li>
  );
}

export function CategoricalBars({ outcomes }: { outcomes: CategoricalOutcome[] }) {
  const state = collecting(outcomes.length, 1);
  if (state.status === 'collecting') {
    return (
      <ChartShell
        kind="categorical-bars"
        field="outcome-bars"
        summary=""
        state={state}
        collectingText="No outcome prices yet."
        plotted={0}
        table={{ caption: '', columns: [], rows: [] }}
      />
    );
  }
  const max = Math.max(0.01, ...outcomes.map((o) => o.probability ?? 0));
  const top = outcomes.slice(0, MAX_BARS);
  const rest = outcomes.slice(MAX_BARS);
  const points: StepPoint[] = top.map((o, i) => ({
    x: Math.max(0, Math.min(1, (o.probability ?? 0) / max)),
    y: i * ROW + ROW / 2,
    text: `${o.label}: ${outcomeValue(o)}${o.volume != null ? `, volume ${fmtUsd(o.volume, { digits: 0 })}` : ''}`,
  }));
  const body = (
    <ol className="ck-bars" data-field="outcome-bars-list">
      {top.map((o, i) => (
        <Row key={i} o={o} max={max} lead={i === 0} />
      ))}
    </ol>
  );
  const after =
    rest.length > 0 ? (
      <details className="ck-more" data-field="outcomes-more">
        <summary>{`${rest.length} more outcome${rest.length === 1 ? '' : 's'}`}</summary>
        <ol className="ck-bars" start={MAX_BARS + 1}>
          {rest.map((o, i) => (
            <Row key={i} o={o} max={max} lead={false} />
          ))}
        </ol>
      </details>
    ) : null;
  return (
    <ChartShell
      kind="categorical-bars"
      field="outcome-bars"
      summary={rankSummary(
        outcomes.map((o) => ({ label: o.label, value: outcomeValue(o) })),
        'outcome',
      )}
      state={state}
      height={top.length * ROW}
      body={body}
      after={after}
      points={points}
      guide="h"
      stepLabel={`Outcome chances, top ${top.length} of ${outcomes.length}`}
      plotted={outcomes.length}
      table={{
        caption: 'Chance of each outcome',
        columns: ['Outcome', 'Chance', 'Volume'],
        rows: outcomes.map((o) => [o.label, outcomeValue(o), o.volume != null ? fmtUsd(o.volume, { digits: 0 }) : '—']),
      }}
    />
  );
}
