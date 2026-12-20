// components/screener/CalibrationPanel.tsx — one market against its calibration bins (plan 10.6; audit VX P1-5, P1-1).
// Server component. Same layout as the edge page: title + kind badge; the hero is the reliability diagram (every live
// stored bin of this market's category and horizon, the ask as a ringed dot) under one sentence, "Resolved NO 97.0% vs
// you pay 91.3%", with "bins as of <date>"; a sticky action card holds the ticket, the Trade button, the proof and the
// risk. Only a live bin shows numbers (D16); the live asks are DISPLAY ONLY (fetched at render, labelled with their
// time, never written); no ask -> "no executable ask", never a number.
import Link from 'next/link';
import { LinkOut } from '@/components/ui/LinkOut';
import { KindBadge } from '@/components/ui/KindBadge';
import { StateChip, ResolutionChip } from '@/components/ui/StateChip';
import { TradeTicket } from '@/components/ui/TradeTicket';
import { LiveQuote } from '@/components/opportunities/LiveQuote';
import { ReliabilityDiagram } from '@/components/charts/ReliabilityDiagram';
import { EdgeBooksVerify } from './EdgeBooksVerify';
import { LOG_CADENCE_NOTE, OLDER_OMITTED_TEXT, HISTORY_LIMIT } from '@/lib/edge-format.mjs';
import { HORIZON_LABELS, LABEL, fmtBinsAsOf, panelModel } from '@/lib/calibration-format.mjs';
import { calFocus, calHero, calTrade, reliabilityModel } from '@/lib/detail-view.mjs';
import { polymarketUrl } from '@/lib/screener-format.mjs';
import { fillTitlePlaceholder } from '@/lib/format-detail.mjs';
import { fmtDateTime, fmtDec, fmtNum, fmtRate } from '@/lib/fmt.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Side = { side: 'YES' | 'NO'; ask: number | null; band: number | null; bandLabel: string | null; binKey: string | null; bin: any };
export interface CurveBin {
  band: number;
  status: string;
  n: number;
  rate: number | null;
  lo: number | null;
  hi: number | null;
  meanPrice: number | null;
}
export interface CalMarketData {
  market: { id: string; question: string | null; endDate: string | null; closed: boolean; volume: number; slug: string | null };
  eventSlug: string | null;
  eventTitle: string | null;
  category: string;
  yesNo: boolean;
  daysToEnd: number | null;
  horizon: string | null;
  sides: Side[];
  booksAt: string | null;
  booksError: string | null; /* a safeError ref, never error text */
  binsMeta: { version: string; marketCount: number; splitDate: string | null; builtAt?: string | null } | null;
  /** PR 5.6: every stored bin of this market's category and horizon, and the bins' own band edges. */
  curve?: CurveBin[];
  bands?: number[] | null;
  current: any[];
  events: { seq: number; kind: string; reason: string | null; at: string; books_sha256: string | null }[];
  olderOmitted?: boolean;
}

const POS: Record<string, string> = {
  below_interval: 'below the interval',
  above_interval: 'above the interval',
  inside_interval: 'inside the interval',
};
const STATUS: Record<string, string> = {
  live: 'live',
  collecting: 'collecting: fewer than 200 markets in a half',
  unconfirmed: 'unconfirmed: bias not repeated out of sample',
  no_bin: 'no bin',
};

export function CalibrationPanel({ d, nowMs = Date.now(), canonical = null }: { d: CalMarketData; nowMs?: number; canonical?: string | null }) {
  const why = !d.yesNo
    ? 'Not a Yes/No market: calibration does not rate it.'
    : d.market.closed
      ? 'This market is closed.'
      : !d.horizon
        ? 'Outside the calibrated horizons (the end date must be 0–60 days away).'
        : null;
  const focus = why ? null : calFocus(d);
  const hero = why ? null : calHero(d);
  const sig = focus?.signal ?? null;
  const rel = focus ? reliabilityModel({ curve: d.curve ?? [], bands: d.bands ?? null, side: focus.side, ask: sig?.ask ?? focus.row.ask }) : null;
  const tr = calTrade(d, nowMs);
  const pmUrl = polymarketUrl(d.eventSlug, d.market.slug);
  const binsAsOf = d.binsMeta ? (fmtBinsAsOf(d.binsMeta.builtAt) ?? 'unknown') : null;
  const horizon = d.horizon ? HORIZON_LABELS[d.horizon as keyof typeof HORIZON_LABELS] : null;
  const missing = sig?.missingAtLastScan ? true : false;

  return (
    <article className="dp" data-zone="calibration-market" data-field="calibration-detail">
      <header className="dp-head">
        <Link href="/?type=statistical" className="dp-back">
          ← Opportunities
        </Link>
        <div className="dp-title-row">
          <KindBadge kind="statistical" />
          <span className="muted dp-small" data-field="calibration-label">
            {LABEL} · {d.category}
            {horizon ? ` · ${horizon}` : ''}
          </span>
        </div>
        <h1 className="dp-title">{d.market.question ?? d.market.id}</h1>
        <p className="dp-sub">
          {d.eventTitle ? <>{fillTitlePlaceholder(d.eventTitle, null)} · </> : null}
          {d.market.endDate ? (
            <>
              ends <time dateTime={d.market.endDate}>{fmtDateTime(d.market.endDate)}</time>
            </>
          ) : (
            'no end date'
          )}
          {pmUrl ? (
            <>
              {' · '}
              <LinkOut href={pmUrl} field="polymarket">
                Market on Polymarket
              </LinkOut>
            </>
          ) : null}
        </p>
      </header>

      <div className="dp-grid">
        <section className="card card-s dp-hero" aria-label="How similar markets resolved">
          {why ? (
            <p className="dp-state" data-field="calibration-why">
              {why}
            </p>
          ) : hero ? (
            <div className="dp-cal-claim" data-field="cal-hero">
              <p className="dp-cal-sentence">
                Resolved {hero.side} <span className="num dp-cal-big">{hero.resolved}</span>
                <span className="dp-cal-vs">vs</span>
                you pay <span className="num dp-cal-big">{hero.pay}</span>
              </p>
              <p className="dp-small muted">{hero.interval}</p>
              {hero.expected && (
                <p className="dp-cal-ev">
                  <span className={missing ? 'num' : 'num tone-s'} data-kind-value="statistical">
                    {hero.expected}
                  </span>
                  <span className="muted dp-small">
                    {' '}
                    {hero.perShare} · {LABEL}
                  </span>
                </p>
              )}
            </div>
          ) : (
            <p className="dp-state" data-field="cal-hero-empty">
              No live bin rates this market&apos;s price yet, so there is no rate to compare with.
            </p>
          )}
          {rel && <ReliabilityDiagram bins={rel.bins} ask={rel.ask} askLabel={rel.askLabel} />}
          {binsAsOf ? (
            <p className="dp-small faint" data-field="bins-as-of">
              bins as of {binsAsOf} · v{d.binsMeta!.version} · {fmtNum(d.binsMeta!.marketCount)} resolved markets · bands by the YES price
            </p>
          ) : (
            <p className="dp-small faint" data-field="bins-as-of">
              No calibration bins have been built yet.
            </p>
          )}
        </section>

        <aside className="card dp-action" aria-label="Trade this signal">
          <h2 className="dp-h2">Trade it</h2>
          <div className="dp-action-body">
            <div className="dp-status">
              {sig && tr.tradable ? (
                <span className="dp-status-live" data-field="status">
                  On the list now
                </span>
              ) : (
                <StateChip icon={sig ? (missing ? 'missing' : 'stale') : 'info'} field="status">
                  {sig
                    ? missing
                      ? 'Missing at last scan: not tradable now'
                      : tr.stale
                        ? 'Quote is stale: not tradable now'
                        : 'On the list, not tradable now'
                    : 'Not on the calibration list'}
                </StateChip>
              )}
              {sig?.resolution ? (
                <>
                  {' '}
                  <ResolutionChip status={sig.resolution} />
                </>
              ) : null}
            </div>
            {sig && <TradeTicket item={sig} />}
            {tr.href ? (
              <LiveQuote
                href={tr.href}
                kind="statistical"
                tradable={tr.tradable}
                stale={tr.stale}
                computedAt={tr.computedAt}
                variant="drawer"
                field="primary-trade"
              />
            ) : (
              <p className="faint dp-small">No Polymarket link was stored for this market.</p>
            )}
            {sig && canonical && sig.booksSha256 && (
              <div className="dp-proof">
                <h3 className="dp-h3">Proof</h3>
                <p className="dp-small muted">The SHA-256 of the order book this signal was priced on. Your browser recomputes it.</p>
                <EdgeBooksVerify canonical={canonical} publishedHash={sig.booksSha256} />
              </div>
            )}
            <div className="dp-risk" data-field="risk-note">
              <StateChip icon="risk">Not guaranteed</StateChip>
              <p className="dp-small">This is a rate from past markets, not a lock: this market can still resolve against you and lose the whole stake.</p>
            </div>
          </div>
        </aside>

        <div className="dp-body">
          {!why && (
            <section className="dp-sec" aria-labelledby="cal-sides">
              <h2 className="dp-h2" id="cal-sides">
                Both sides against their bin
              </h2>
              <div className="dp-scroll" tabIndex={0} role="region" aria-label="Each side against its bin">
                <table className="dp-table" data-field="calibration-panel">
                  <caption className="sr-only">Each side&apos;s ask against the bin for its YES-price band</caption>
                  <thead>
                    <tr>
                      <th scope="col">Side</th>
                      <th scope="col" className="r">
                        Ask now
                      </th>
                      <th scope="col" title="Bins are by the YES price; a NO ask of p sits in the band of 1 − p">
                        YES-price band
                      </th>
                      <th scope="col">Bin</th>
                      <th scope="col" className="r">
                        n
                      </th>
                      <th scope="col" className="r">
                        Resolved (95% interval)
                      </th>
                      <th scope="col">Ask vs bin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.sides.map((s) => {
                      const pm = panelModel({ bin: s.bin, side: s.side, ask: s.ask }) as ReturnType<typeof panelModel> & { position?: string | null };
                      return (
                        <tr key={s.side} className={focus?.side === s.side ? 'is-focus' : undefined}>
                          <th scope="row">{s.side}</th>
                          <td className="r num">{s.ask == null ? 'no executable ask' : fmtDec(s.ask, 3)}</td>
                          <td className="num">{s.bandLabel ?? '—'}</td>
                          <td data-field="bin-status">{STATUS[pm.status] ?? pm.status}</td>
                          <td className="r num">{fmtNum(pm.n)}</td>
                          <td className="r num">{pm.rate == null ? '—' : `${fmtRate(pm.rate)} (${fmtRate(pm.lo)}–${fmtRate(pm.hi)})`}</td>
                          <td>{pm.position ? POS[pm.position] : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="dp-small faint">
                {d.booksError
                  ? `Live asks unavailable right now (ref ${d.booksError}).`
                  : d.booksAt
                    ? `Asks fetched ${fmtDateTime(d.booksAt)}: display only, not recorded.`
                    : 'No books fetched.'}
              </p>
            </section>
          )}

          <section className="dp-sec" aria-labelledby="cal-log">
            <h2 className="dp-h2" id="cal-log">
              Signal log
            </h2>
            {d.events.length === 0 ? (
              <p className="dp-small muted">No recorded signals for this market.</p>
            ) : (
              <details className="dp-log">
                <summary>
                  Event log ({d.events.length}
                  {d.olderOmitted ? `, ${OLDER_OMITTED_TEXT}` : ''})
                </summary>
                <div className="dp-scroll" tabIndex={0} role="region" aria-label="Signal log">
                  <table className="dp-table" data-field="signal-log">
                    <caption className="sr-only">Every logged signal event, newest first</caption>
                    <thead>
                      <tr>
                        <th scope="col">When</th>
                        <th scope="col">Event</th>
                        <th scope="col">Books hash</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.events.map((e) => (
                        <tr key={e.seq}>
                          <td className="num">{fmtDateTime(e.at)}</td>
                          <td>
                            {e.kind}
                            {e.reason ? ` (${e.reason})` : ''}
                          </td>
                          <td className="num faint">{e.books_sha256?.slice(0, 12) ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
            {d.olderOmitted && (
              <p className="dp-small muted" data-field="older-omitted">
                Only the latest {HISTORY_LIMIT} events are shown; {OLDER_OMITTED_TEXT}.
              </p>
            )}
            {d.events.length > 0 && (
              <p className="dp-small faint" data-field="log-cadence">
                {LOG_CADENCE_NOTE}
              </p>
            )}
            <p className="dp-small">
              <Link href="/how-it-works">How calibration works</Link>
            </p>
          </section>
        </div>
      </div>
    </article>
  );
}
