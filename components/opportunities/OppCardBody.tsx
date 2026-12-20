'use client';
// components/opportunities/OppCardBody.tsx — an opportunity card's markup from compact, already formatted data (PR 5.3).
// Client for the same reason as AllRows.tsx: page weight. A server card costs its markup plus its element tree in the
// flight payload; this one costs its markup plus one small props object. The server builds CardData in
// Opportunities.tsx (GuaranteedCard / StatCard) with lib/fmt.mjs and lib/opportunities-format.mjs; nothing here
// formats or computes a number. The sparkline arrives server-rendered (`spark`), so the chart kit stays on the server.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { KindBadge } from '@/components/ui/KindBadge';
import { StateChip, ResolutionChip, type StateIcon } from '@/components/ui/StateChip';
import { LiveQuote } from './LiveQuote';

/** A card's data. Optional fields are left out when empty (Opportunities.tsx cardData drops null and false), so the
 *  page payload carries only what the card shows. */
export interface CardData {
  k: string;
  g?: boolean;
  title: string;
  /** value text and its tone class (kind colour only while not missing / dust) */
  value: string;
  tone?: string;
  /** guaranteed: [per share, size, %/yr, days]; statistical: one line */
  facts: string[];
  lock?: string;
  legs?: string;
  /** guaranteed: why the legs never all lose, one sentence (lib/edge-format.mjs whyLegsLine, PR P1-7) */
  why?: string;
  /** guaranteed stability: label, flickering?, missing?, the tail ("open 2h 0m") */
  stab?: { label: string; flick?: boolean; missing?: boolean; tail: string };
  hurdle?: string;
  risk?: string;
  bin?: string;
  exposure?: string;
  untr?: [StateIcon, string, string];
  /** UMA resolution flag (PR 6.4): the worst leg's for an edge, the market's for a signal */
  res?: 'proposed' | 'disputed';
  dim?: boolean;
  trade?: { href: string; tradable: boolean; stale: boolean; at: string | null };
  /** full page when there is no Polymarket link */
  open?: string;
  details: string;
}

export function OppCardBody({ c, spark = null }: { c: CardData; spark?: ReactNode }) {
  const kind = c.g ? 'guaranteed' : 'statistical';
  return (
    <article className={`opp-card ${c.g ? 'is-g' : 'is-stat'}${c.dim ? ' is-untradable' : ''}`} data-field="opp-card" data-kind={kind}>
      <div className="opp-card-top">
        <h3 className="opp-card-title">{c.title}</h3>
        <KindBadge kind={kind} />
      </div>
      <div className="opp-card-hero">
        <div className={`opp-value num${c.g ? '' : ' is-exp'} ${c.tone}`}>
          {c.value}
          <span className="opp-value-note">{c.g ? 'locked in' : 'exp.'}</span>
        </div>
        {spark}
      </div>
      {c.g ? (
        <div className="opp-facts num">
          {c.facts[0]} · {c.facts[1]} · <span data-field="annualized">{c.facts[2]}</span> · {c.facts[3]}
        </div>
      ) : (
        <div className="opp-facts num muted">{c.facts[0]}</div>
      )}
      {c.lock && (
        <div className="opp-line muted" data-field="locked-until">
          {c.lock}
        </div>
      )}
      {c.legs && <div className="opp-legs num">{c.legs}</div>}
      {c.why && (
        <div className="opp-line muted" data-field="why-line">
          {c.why}
        </div>
      )}
      {c.risk && (
        <div className="opp-line num" data-field="risk-line">
          {c.risk}
        </div>
      )}
      {c.bin && (
        <div className="opp-line num muted" data-field="bin-line">
          {c.bin}
        </div>
      )}
      {c.stab && (
        <div className="opp-line">
          {c.stab.missing ? (
            <span className="muted">{c.stab.label}</span>
          ) : c.stab.flick ? (
            <StateChip icon="flicker" field="stability">
              {c.stab.label}
            </StateChip>
          ) : (
            <span data-field="stability">{c.stab.label}</span>
          )}
          <span className="muted"> · {c.stab.tail}</span>
          {c.hurdle && (
            <>
              {' '}
              <StateChip icon="hurdle" field="below-hurdle">
                {c.hurdle}
              </StateChip>
            </>
          )}
        </div>
      )}
      {c.exposure && (
        <div className="opp-line muted" data-field="exposure">
          {c.exposure}
        </div>
      )}
      {c.res && (
        <div className="opp-line">
          <ResolutionChip status={c.res} />
        </div>
      )}
      {c.untr && (
        <div className="opp-line">
          <StateChip icon={c.untr[0]} field={c.untr[2]}>
            {c.untr[1]}
          </StateChip>
        </div>
      )}
      <div className="opp-actions">
        {c.trade ? (
          <LiveQuote href={c.trade.href} kind={kind} tradable={c.trade.tradable} stale={c.trade.stale} computedAt={c.trade.at} field="trade" />
        ) : (
          <Link className="btn btn-quiet" href={c.open ?? '/'}>
            Open
          </Link>
        )}
        <Link className="btn btn-quiet" href={c.details} scroll={false} data-field="details" data-opens={c.k}>
          Details
        </Link>
      </div>
    </article>
  );
}
