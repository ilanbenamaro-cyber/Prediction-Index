// components/zones/DeadlineCdfDetailView.tsx — Zone 2 detail for a proven DEADLINE LADDER (derived.kind ===
// 'deadline_cdf', "X by date1…daten"): the implied timing curve.
//
// Same frame as CategoricalDetailView (header, headline, trust band with as-of · methodology · sha256 verify,
// ShapeNotice, key metrics, narrative, history, methodology copy). The centre is the curve: one bar per date
// (chance it happens BY that date, adjusted so it never falls with time), the chance per window between dates,
// the median window with its bid/ask range, order breaks (linked to the screener edge when one is current),
// and the dates left off the curve. Every number is read from the record — nothing is interpolated or filled in
// between dates. Bars use the neutral data colour: green/amber/red carry D31 meanings and never mark the curve.
// Server component (no client state); canonicalizes raw_inputs server-side for the in-browser verify.
import Link from 'next/link';
import { canonicalizeRawInputs } from '@/core/fetch.js';
import { boundText } from '@/lib/bounds-format.mjs';
import { displayTitle, fmtDeltaPp, daysToExpiryLabel, platformLabel } from '@/lib/format-detail.mjs';
import { windowLabel, medianText, bandText, notComparableText, orderBreakItems, windowHazards, windowBoundsText, hazardText } from '@/lib/deadline-cdf-format.mjs';
import { ConfidenceBadges, ConfidenceBasisGroup, signalBarStyle } from './ConfidenceBasis';
import { VolumeCard } from './VolumeCard';
import { ShapeNotice } from './ShapeNotice';
import { HashVerify } from './HashVerify';
import { DetailFreshness } from './DetailFreshness';
import { PriceAge } from './PriceAge';
import { RefreshButton } from './RefreshButton';
import { TrendHistorySection, type HistoryUI } from './TrendHistory';
import type { MarketRecord, ServeBody, DeadlineCdfDerived, DeadlineLeg, LegMovement, LegMovementHorizon } from './market-record';
import { fmtDateTime, fmtRelative, fmtDay, fmtPct } from '@/lib/fmt.mjs';

const LIFECYCLE_CLASS: Record<string, string> = { OPEN: 'state-open', CLOSED_PENDING: 'state-pending', RESOLVED: 'state-resolved' };
const LIFECYCLE_LABEL: Record<string, string> = { OPEN: 'OPEN', CLOSED_PENDING: 'CLOSED · PENDING', RESOLVED: 'RESOLVED' };


/** One horizon's change for one leg: "+1.2 pp", "—" (no matching day), or "collecting (n/N days)". */
function MoveBit({ h, deadline, label }: { h: LegMovementHorizon | undefined; deadline: string; label: string }) {
  if (!h) return null;
  if (h.status === 'collecting') return <span className="faint">{label} collecting ({h.days_have}/{h.days_needed} days)</span>;
  const v = h.by_deadline[deadline] ?? null;
  // neutral on purpose: the sign is in the text; up/down colours are D31's green/red meanings
  return <span className="tl-move">{label} {v == null ? '—' : `${fmtDeltaPp(v)} pp`}</span>;
}

export function DeadlineCdfDetailView({ record, envelope, hist, movement, edges, addControl }: {
  record: MarketRecord; envelope: ServeBody; hist?: HistoryUI; movement?: LegMovement | null;
  edges?: { id: string; legIds: string[] }[]; addControl?: React.ReactNode;
}) {
  const s = record?.snapshot ?? {};
  const d = (s?.derived ?? { kind: 'deadline_cdf' }) as DeadlineCdfDerived;
  const asset = record?.asset ?? {};
  const lifecycleState: string = s?.lifecycle?.state ?? envelope?.lifecycle_state ?? 'OPEN';
  const isFinal = lifecycleState === 'RESOLVED';
  const conf = d.confidence ?? {};
  const fresh = d.freshness ?? {};
  const rawSha: string = s?.source?.raw_sha256 ?? '';
  const canonical = Array.isArray(s?.raw_inputs) ? canonicalizeRawInputs(s.raw_inputs) : '';

  const legs: DeadlineLeg[] = d.legs ?? [];
  const windows = d.windows ?? [];
  const happened = d.happened ?? null;
  const hasCurve = !happened && windows.length > 0;
  const lastCurveLeg = [...legs].reverse().find((l) => l.adjusted_probability != null) ?? null;
  const median = hasCurve ? medianText(d.median, windows) : null;
  const band = hasCurve ? bandText(d.band, windows) : null;
  const hazards = hasCurve ? windowHazards(windows, d.legs ?? []) : [];
  const medianIdx = d.median && 'window_index' in d.median ? d.median.window_index : d.median ? windows.length - 1 : -1;
  const breaks = orderBreakItems(d.order_breaks, legs, edges ?? []);
  const notComparable = d.not_comparable ?? [];
  // A bar shows the adjusted chance on a curve; with no curve (happened / < 2 priced dates) the raw price.
  const valueOf = (l: DeadlineLeg) => (hasCurve ? l.adjusted_probability ?? null : l.raw_probability ?? null);
  const totalVolume = d.total_volume ?? legs.reduce((sum, l) => sum + (l.volume ?? 0), 0);
  const priced = legs.filter((l) => valueOf(l) != null).length;

  return (
    <article className="detail-view" data-zone="detail-view" data-kind="deadline_cdf" data-market-id={envelope?.market_id} data-lifecycle={lifecycleState}>
      <header className="detail-head">
        <div>
          <h1 className="detail-title" data-field="title">{displayTitle(asset.name, envelope?.market_id)}</h1>
          <div className="detail-sub muted">
            {platformLabel(asset.platform)}{asset.resolves ? ` · resolves ${asset.resolves}` : ''}
            {!isFinal && daysToExpiryLabel(asset.resolves) && <span data-field="days-to-expiry"> · {daysToExpiryLabel(asset.resolves)}</span>}
            {asset.market_url && <> · <a href={asset.market_url} target="_blank" rel="noopener">view market ↗</a></>}
            <> · <span className="tl-tag">TIMING</span></>
          </div>
        </div>
        <div className="detail-head-actions">
          {addControl}
          {envelope?.market_id && lifecycleState !== 'RESOLVED' && <RefreshButton slug={envelope.market_id} />}
          <span className={`detail-lifecycle ${LIFECYCLE_CLASS[lifecycleState] ?? ''}`} data-field="lifecycle">
            ● {LIFECYCLE_LABEL[lifecycleState] ?? lifecycleState}
          </span>
        </div>
      </header>

      {isFinal && (
        <div className="detail-resolved" data-field="resolved-banner">
          <span className="detail-resolved-tag">RESOLVED</span>
          <span className="detail-resolved-band">{happened ? `happened by ${fmtDay(happened.by)}` : 'settled'}</span>
          <span className="detail-resolved-note faint">final record · served from cache, not re-pulled live</span>
        </div>
      )}

      {/* HEADLINE — when it happens (median window + range), or "happened by", or no curve */}
      <div className="detail-headline" style={signalBarStyle(conf, isFinal)}>
        <div className="detail-metric detail-metric-wide">
          {happened ? (
            <>
              <span className="label">Outcome</span>
              <span className="detail-hero num" data-field="happened">Happened by {fmtDay(happened.by)}</span>
              <span className="detail-band faint">a date settled Yes, so every later date is Yes too</span>
            </>
          ) : hasCurve ? (
            <>
              <span className="label">Median</span>
              <span className="detail-hero tl-hero" data-field="median">{median ?? '—'}</span>
              <span className="detail-band faint" data-field="median-band">{band ? `range: ${band}` : 'no range: a date has no two-sided book'} <PriceAge asOf={s.fetched_at} isFinal={isFinal} /></span>
            </>
          ) : (
            <>
              <span className="label">Timing</span>
              <span className="detail-hero tl-hero" data-field="no-curve">No timing curve</span>
              <span className="detail-band faint">not enough priced dates for a timing curve <PriceAge asOf={s.fetched_at} isFinal={isFinal} /></span>
            </>
          )}
        </div>
        <div className="detail-metric">
          <span className="label">{hasCurve && lastCurveLeg ? `By ${lastCurveLeg.label}` : 'Priced dates'}</span>
          <span className="detail-conf num" data-field="last-date-chance">{hasCurve && lastCurveLeg ? fmtPct(lastCurveLeg.adjusted_probability) : `${priced} of ${legs.length}`}</span>
          <span className="detail-band faint">{hasCurve ? 'chance by the last priced date' : 'dates with a price'}</span>
        </div>
        <div className="detail-metric">
          <span className="label">Confidence</span>
          <ConfidenceBadges confidence={conf} />
        </div>
      </div>

      {/* TRUST BAND — identical to every other detail */}
      <div className="detail-trust" data-field="trust">
        <ConfidenceBasisGroup confidence={conf} />
        <div className="trust-prov">
          <span className="label">As of</span>
          <span className="num" data-field="as-of" title={fmtRelative(s.fetched_at)}>{fmtDateTime(s.fetched_at)}</span>
          <DetailFreshness asOf={fresh.as_of ?? null} staleAfter={fresh.stale_after ?? null} fetchedAt={s.fetched_at ?? null} isFinal={isFinal} />
          <span className="trust-sep">·</span>
          <span className="label">methodology</span><span className="num">v{record.methodology_version ?? '—'}</span>
          <span className="trust-sep">·</span>
          <span className="label">sha256</span>
          {rawSha && canonical ? <HashVerify canonical={canonical} publishedHash={rawSha} /> : <span className="faint">unavailable</span>}
        </div>
      </div>

      <ShapeNotice label="DEADLINE LADDER" field="timing-notice">
        Each date asks whether it happens <b>by</b> that date, so the chance can only grow with time. Where prices dip
        we smooth them into a never-falling curve (raw prices stay in the table and the hash). Nothing is filled in
        between dates.
      </ShapeNotice>

      {breaks.map((b, i) => (
        <ShapeNotice key={i} label="ORDER BREAK" field="order-break">
          {b.later} is priced {b.gapPp} pp below {b.earlier}, though it cannot be less likely.{' '}
          {b.edgeId
            ? <Link href={`/edge/${b.edgeId}`} data-field="order-break-edge">see the edge →</Link>
            : <span className="faint">no current screener edge for this event</span>}
        </ShapeNotice>
      ))}

      <section className="detail-section" data-field="key-metrics">
        <h2 className="detail-h2">Key metrics</h2>
        <div className="detail-analytics">
          <div className="acard" data-field="pcard-priced">
            <div className="label">Dates on the curve</div>
            <div className="acard-v">{priced} of {legs.length}</div>
            <div className="acard-s faint">{notComparable.length ? `${notComparable.length} more left off` : 'with a price'}</div>
          </div>
          <VolumeCard liquidity={d.liquidity} allTimeVolume={totalVolume} />
        </div>
      </section>

      <p className="detail-narrative" data-field="narrative">{`${d.narrative ?? ''}${hist?.synthesis ? ` ${hist.synthesis}` : ''}`}</p>

      {/* THE CURVE — one bar per date */}
      <section className="detail-section">
        <h2 className="detail-h2">Chance it happens by each date <span className="faint">· {hasCurve ? 'adjusted' : 'raw market prices'}</span> <PriceAge asOf={s.fetched_at} isFinal={isFinal} /></h2>
        {!hasCurve && !happened && <p className="tl-note faint" data-field="no-curve-note">Not enough priced dates for a timing curve; prices shown raw.</p>}
        <div className="tl-bars" data-field="timing-bars">
          {legs.map((l) => {
            const v = valueOf(l);
            return (
              <div className="tl-row" key={l.id} data-field="timing-leg">
                <div className="tl-label">
                  <span className="tl-name">{l.label}</span>
                  <span className="tl-date faint num">{fmtDay(l.deadline)}</span>
                </div>
                <div className="tl-track" aria-hidden="true">
                  {v != null && <div className="tl-fill" style={{ width: `${Math.max(0, Math.min(1, v)) * 100}%` }} />}
                </div>
                <div className="tl-value num">{l.bound_only ? boundText(l.bound_only, l.raw_probability) : v == null ? <span className="faint">no price</span> : fmtPct(v)}</div>
                <div className="tl-meta num">
                  {l.settled === 'yes' && <span>settled Yes · </span>}
                  {l.settled === 'no' && <span>settled No · </span>}
                  {hasCurve && l.raw_probability != null && <span className="faint">raw {fmtPct(l.raw_probability)} · </span>}
                  {hasCurve && l.adjusted_probability != null && movement
                    ? <><MoveBit h={movement.d7} deadline={l.deadline} label="7d" /> · <MoveBit h={movement.d30} deadline={l.deadline} label="30d" /></>
                    : null}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {hasCurve && (
        <section className="detail-section">
          <h2 className="detail-h2">Chance per window <span className="faint">· sums to 100%</span> <PriceAge asOf={s.fetched_at} isFinal={isFinal} /></h2>
          <ul className="tl-windows" data-field="timing-windows">
            {windows.map((w, i) => (
              <li key={i} className={`tl-win${i === medianIdx ? ' is-median' : ''}`}>
                <span className="tl-win-label">{windowLabel(w)}</span>
                <span className="tl-win-p num">{fmtPct(w.probability)}</span>
                {i === medianIdx && <span className="tl-win-tag faint">median</span>}
                {windowBoundsText(w) && <span className="tl-win-bounds faint num" data-field="window-bounds">{windowBoundsText(w)}</span>}
                {hazardText(hazards[i]) && <span className="tl-win-hazard faint num" data-field="window-hazard">{hazardText(hazards[i])}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {notComparable.length > 0 && (
        <section className="detail-section">
          <h2 className="detail-h2">Left off the curve</h2>
          <ul className="tl-nc" data-field="not-comparable">
            {notComparable.map((n) => (
              <li key={n.id}><b>{n.label}</b> <span className="faint">— {notComparableText(n.reason)}</span></li>
            ))}
          </ul>
        </section>
      )}

      {hist && <TrendHistorySection hist={hist} unit="" label={lastCurveLeg ? `Chance by ${lastCurveLeg.label}` : 'Chance by the last date'} />}

      <details className="detail-method">
        <summary>How these numbers are computed (methodology v{record.methodology_version ?? '—'})</summary>
        <ul>
          <li><b>Deadline ladder</b>: each date is its own Yes/No market (&ldquo;by this date&rdquo;). We only show a curve once the dates are proven to share one set of rules, so a later date really includes every earlier one.</li>
          <li><b>Adjusted</b>: a later date can&apos;t be less likely than an earlier one, so prices that dip are smoothed into a never-falling curve, weighted by volume. The raw midpoints are what enter raw_inputs and the hash.</li>
          <li><b>Windows</b>: the chance it happens between two dates is the difference between them. Nothing is filled in between dates. &ldquo;After the last date or never&rdquo; is everything the last date does not cover.</li>
          <li><b>Median</b>: the first window where the chance reaches 50%. <b>Range</b>: the same reading on the bid and ask prices, shown as computed. <b>Order break</b>: a later date priced more than 0.5 pp below an earlier one.</li>
          <li><b>Quotes allow</b>: the window&apos;s chance read from the bid and ask prices of its two dates (later bid − earlier ask to later ask − earlier bid). <b>If not before</b>: the chance it happens in that window given it has not happened earlier (window ÷ what is left), with the same range from the quotes. No values are filled in between dates.</li>
          <li><b>Movement</b>: change in the adjusted chance per date over 7 and 30 days, from stored daily snapshots; &ldquo;collecting&rdquo; until enough days exist. <b>Provenance</b>: re-verifiable sha256 (button above).</li>
        </ul>
      </details>
    </article>
  );
}
