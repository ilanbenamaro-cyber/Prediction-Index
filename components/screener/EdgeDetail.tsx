// components/screener/EdgeDetail.tsx — one guaranteed edge (plan 10.6; audit VX P1-5, CQ P2-5). Server component; the
// client islands are the Trade button (LiveQuote) and the hash check. ONE rendering in two modes:
//   full    (/edge/[id]): title + kind badge; hero; LegList · MathLine · DepthLadder per leg; SpellTimeline and the
//           collapsed event log; a sticky action card (status + the UMA resolution chip of PR 6.4, TradeTicket, Trade,
//           hash, resolution risk, fee model);
//   compact (the Opportunities drawer): the same pieces in one column, without the page header and the raw log.
// Colour follows ruling R3: green only on the hero value of a live edge, the hero card's rule, the badge and a live
// Trade button; every state is a neutral StateChip.
import Link from 'next/link';
import { fmtDateTime, fmtMinutes, fmtCents, fmtUsd } from '@/lib/fmt.mjs';
import { polymarketUrl } from '@/lib/screener-format.mjs';
import {
  historyRows,
  historySpells,
  netClass,
  edgeStatus,
  fillLine,
  mathsLine,
  RESOLUTION_RISK_NOTE,
  gapsText,
  OLDER_OMITTED_TEXT,
  HISTORY_LIMIT,
  LOG_CADENCE_NOTE,
} from '@/lib/edge-format.mjs';
import { edgeHero, edgeTrade, legRows, timelineModel } from '@/lib/detail-view.mjs';
import { EdgeBooksVerify } from './EdgeBooksVerify';
import { LiveQuote } from '@/components/opportunities/LiveQuote';
import { KindBadge } from '@/components/ui/KindBadge';
import { LinkOut } from '@/components/ui/LinkOut';
import { StateChip, ResolutionChip } from '@/components/ui/StateChip';
import { edgeHeading } from '@/lib/format-detail.mjs';
import { TradeTicket } from '@/components/ui/TradeTicket';
import { LegList } from '@/components/ui/LegList';
import { MathLine } from '@/components/ui/MathLine';
import { DepthLadder } from '@/components/charts/DepthLadder';
import { SpellTimeline } from '@/components/charts/SpellTimeline';

interface Level {
  price: number;
  size: number;
}
interface Leg {
  marketId: string;
  token: string;
  side: 'YES' | 'NO';
  question: string;
  slug?: string;
  resolution?: 'proposed' | 'disputed';
}
export interface EdgeData {
  id: string;
  family: string;
  eventId: string;
  eventSlug?: string;
  eventTitle?: string;
  legs: Leg[];
  payout: number;
  maxLevels: number;
  shares: number;
  perShareCost: number;
  gross: number;
  net: number;
  netPerShare: number;
  annualized: number | null;
  daysToResolution: number | null;
  minOrderShares?: number | null;
  tradable: boolean;
  reason: string | null;
  booksSha256: string;
  booksUsed: Level[][];
  computedAt: string;
  feeModel?: 'worst_of_two_topup';
  netUsdcFee?: number;
  netShareFee?: number;
  legShares?: number[];
  resolutionRule?: 'uma_status_v1';
  resolution?: 'proposed' | 'disputed';
}
export interface EdgeEvent {
  seq: number;
  kind: string;
  at: string;
  edge: EdgeData | null;
}
/** The Trade button's inputs when the caller already judged them (the drawer passes its list item's verdict). */
export interface TradeOverride {
  href: string | null;
  tradable: boolean;
  stale: boolean;
  computedAt: string | null;
}

/** "0.2¢" or "0.2 – 0.3¢"; "—" when unknown. */
function range(lo: number | null, hi: number | null, fmt: (v: number) => string) {
  if (lo == null || hi == null) return '—';
  return lo === hi ? fmt(lo) : `${fmt(lo)} – ${fmt(hi)}`;
}

export function EdgeDetail({
  edge,
  current,
  firstSeenAt,
  updatedAt,
  events,
  canonical,
  nowMs,
  olderOmitted = false,
  absentScans = 0,
  gaps = 0,
  compact = false,
  trade,
}: {
  edge: EdgeData;
  current: boolean;
  firstSeenAt: string;
  updatedAt: string;
  events: EdgeEvent[];
  canonical: string | null;
  nowMs: number;
  olderOmitted?: boolean;
  absentScans?: number;
  gaps?: number;
  compact?: boolean;
  trade?: TradeOverride;
}) {
  const st = edgeStatus(edge, { current, nowMs, absentScans });
  const live = st.tone === 'up';
  const feesUnknown = mathsLine(edge).feesUnknown;
  const hero = edgeHero(edge);
  const def = edgeTrade(edge, { current, nowMs, absentScans });
  const tr = trade ? { ...def, ...trade, href: trade.href ?? def.href } : def;
  const tl = timelineModel(events, { nowMs, openGaps: gaps });
  const spells = historySpells(events, { openGaps: gaps });
  const hist = historyRows(events);
  const eventUrl = polymarketUrl(edge.eventSlug);
  const title = edgeHeading(edge) ?? `Edge ${edge.id}`; // VX P1-14: the gamma title's "___" filled from the legs

  const status = live ? (
    <span className="dp-status-live" data-field="status">
      Tradable now
    </span>
  ) : (
    <StateChip icon={st.tone === 'warn' ? 'untradable' : current ? 'stale' : 'info'} field="status">
      {st.text}
    </StateChip>
  );

  const action = (
    <div className="dp-action-body">
      <div className="dp-status">
        {status}
        {!current && edge.reason ? <span className="faint"> last state: untradable, {edge.reason}</span> : null}
        {edge.resolution ? (
          <>
            {' '}
            <ResolutionChip status={edge.resolution} />
          </>
        ) : null}
      </div>
      <TradeTicket item={edge} />
      {tr.href ? (
        <LiveQuote
          href={tr.href}
          kind="guaranteed"
          tradable={tr.tradable}
          stale={tr.stale}
          computedAt={tr.computedAt}
          variant="drawer"
          legs={edge.legs.length}
          field="primary-trade"
        />
      ) : (
        <p className="faint dp-small">No Polymarket link was stored for this event.</p>
      )}
      {canonical && edge.booksSha256 && (
        <div className="dp-proof">
          <h3 className="dp-h3">Proof</h3>
          <p className="dp-small muted">The SHA-256 of the order books this was priced on. Your browser recomputes it.</p>
          <EdgeBooksVerify canonical={canonical} publishedHash={edge.booksSha256} />
        </div>
      )}
      <div className="dp-risk" data-field="risk-note">
        <StateChip icon="risk">Resolution risk</StateChip>
        <p className="dp-small">{RESOLUTION_RISK_NOTE}</p>
      </div>
    </div>
  );

  return (
    <article
      className={`dp${compact ? ' dp-compact' : ''}`}
      data-field="edge-detail"
      data-mode={compact ? 'compact' : 'full'}
      aria-label={compact ? 'Edge details' : undefined}
    >
      {!compact && (
        <header className="dp-head">
          <Link href="/" className="dp-back">
            ← Opportunities
          </Link>
          <div className="dp-title-row">
            <KindBadge kind="guaranteed" />
            <span className="muted dp-small">
              {edge.family} edge · {edge.legs.length} legs · id {edge.id}
            </span>
          </div>
          <h1 className="dp-title" data-field="event-title">
            {title}
          </h1>
          <p className="dp-sub">
            First seen{' '}
            <time dateTime={firstSeenAt} data-field="first-seen">
              {fmtDateTime(firstSeenAt)}
            </time>
            {' · '}
            {current ? 'last scan' : 'last seen'} <time dateTime={updatedAt}>{fmtDateTime(updatedAt)}</time>
            {eventUrl ? (
              <>
                {' · '}
                <LinkOut href={eventUrl} field="polymarket-event">
                  Event on Polymarket
                </LinkOut>
              </>
            ) : null}
          </p>
        </header>
      )}

      <div className="dp-grid">
        <section className="card card-g dp-hero" aria-label="What the edge pays">
          <div className="dp-hero-value">
            <span className={`num dp-hero-num ${netClass(edge.net, { feesUnknown, live })}`} data-field="hero-net" data-kind-value="guaranteed">
              {hero.value}
            </span>
            <span className="dp-hero-note">{hero.note}</span>
          </div>
          <dl className="dp-stats">
            {hero.stats.map((s) => (
              <div key={s.key} data-field={`hero-${s.key}`}>
                <dt>{s.label}</dt>
                <dd className="num">{s.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <aside className={compact ? 'dp-action is-inline' : 'card dp-action'} aria-label="Trade this edge">
          {!compact && <h2 className="dp-h2">Trade it</h2>}
          {action}
        </aside>

        <div className="dp-body">
          <section className="dp-sec" aria-labelledby={`legs-${edge.id}`}>
            <h2 className="dp-h2" id={`legs-${edge.id}`}>
              Legs: buy every one
            </h2>
            <LegList legs={legRows(edge)} />
          </section>

          <section className="dp-sec" aria-labelledby={`maths-${edge.id}`}>
            <h2 className="dp-h2" id={`maths-${edge.id}`}>
              The maths
            </h2>
            <MathLine edge={edge} />
          </section>

          <section className="dp-sec" aria-labelledby={`depth-${edge.id}`}>
            <h2 className="dp-h2" id={`depth-${edge.id}`}>
              Order book depth
            </h2>
            <p className="dp-small muted">Each leg&apos;s ask levels as walked, cheapest first; the line marks the shares bought on that leg.</p>
            <div className="dp-depth">
              {edge.legs.map((l, i) => (
                <DepthLadder key={l.token ?? i} title={`Leg ${i + 1}: ${l.side}`} levels={edge.booksUsed[i] ?? []} fill={edge.legShares?.[i] ?? edge.shares} />
              ))}
            </div>
            <p className="dp-small faint" data-field="fill-line">
              {fillLine(edge)}
            </p>
          </section>

          <section className="dp-sec" aria-labelledby={`hist-${edge.id}`}>
            <h2 className="dp-h2" id={`hist-${edge.id}`}>
              History
            </h2>
            <SpellTimeline from={tl.from} to={tl.to} spells={tl.spells} />
            {compact && spells.length > 0 && (
              <ul className="dp-spells">
                {spells.slice(0, 3).map((s, i) => (
                  <li key={i} className="num">
                    {s.truncated ? '… ' : ''}
                    {s.from} → {s.open ? (absentScans > 0 ? 'still open, missing at last scan' : 'still open') : `${s.to} (${fmtMinutes(s.minutes)})`}
                    {s.reopens ? ` · reopened ${s.reopens}×` : ''}
                    {gapsText(s.gaps) ? ` · ${gapsText(s.gaps)}` : ''}
                  </li>
                ))}
              </ul>
            )}
            {olderOmitted && (
              <p className="dp-small muted" data-field="older-omitted">
                Only the latest {HISTORY_LIMIT} events are shown; {OLDER_OMITTED_TEXT}.
              </p>
            )}
            <p className="dp-small faint" data-field="log-cadence">
              Openings less than 10 minutes apart are one spell. {LOG_CADENCE_NOTE}
            </p>
            {!compact && hist.length > 0 && (
              <details className="dp-log">
                <summary>
                  Event log ({hist.length}
                  {olderOmitted ? `, ${OLDER_OMITTED_TEXT}` : ''})
                </summary>
                <div className="dp-scroll" tabIndex={0} role="region" aria-label="Open spells">
                  <table className="dp-table" data-field="history-spells">
                    <caption className="sr-only">Open spells</caption>
                    <thead>
                      <tr>
                        <th scope="col">Open</th>
                        <th scope="col">Until</th>
                        <th scope="col" className="r">
                          Net/sh
                        </th>
                        <th scope="col" className="r">
                          Size
                        </th>
                        <th scope="col">Changes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {spells.map((s, i) => (
                        <tr key={i}>
                          <td className="num">
                            {s.truncated ? '… ' : ''}
                            {s.from}
                          </td>
                          <td className="num">
                            {s.open ? (
                              absentScans > 0 ? (
                                'still open, missing at last scan'
                              ) : (
                                'still open'
                              )
                            ) : (
                              <>
                                {s.to} <span className="faint">({fmtMinutes(s.minutes)})</span>
                              </>
                            )}
                          </td>
                          <td className="r num">
                            {range(s.netMin, s.netMax, fmtCents)}
                            {s.feesUnknown && (
                              <>
                                {' '}
                                <StateChip icon="fee">fees unknown</StateChip>
                              </>
                            )}
                          </td>
                          <td className="r num">{range(s.sizeMin, s.sizeMax, fmtUsd)}</td>
                          <td className="faint">
                            {[
                              s.reopens ? `reopened ${s.reopens}×` : null,
                              s.resizes ? `${s.resizes} size change${s.resizes === 1 ? '' : 's'}` : null,
                              gapsText(s.gaps),
                            ]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <table className="dp-table" data-field="history">
                    <caption className="sr-only">Every logged event, newest first</caption>
                    <thead>
                      <tr>
                        <th scope="col">When</th>
                        <th scope="col">Event</th>
                        <th scope="col" className="r">
                          Net/sh
                        </th>
                        <th scope="col" className="r">
                          Size
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {hist.map((h) => (
                        <tr key={h.seq}>
                          <td className="num">{h.at}</td>
                          <td>{h.kind}</td>
                          <td className="r num">
                            {h.netPerShare == null ? '—' : fmtCents(h.netPerShare)}
                            {h.feesUnknown && (
                              <>
                                {' '}
                                <StateChip icon="fee">fees unknown</StateChip>
                              </>
                            )}
                          </td>
                          <td className="r num">{h.sizeUsd == null ? '—' : fmtUsd(h.sizeUsd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </section>
        </div>
      </div>
    </article>
  );
}
