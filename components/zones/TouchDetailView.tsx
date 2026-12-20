// components/zones/TouchDetailView.tsx — Zone 2 detail for a DIRECTIONAL-TOUCH market.
//
// Rendered by MarketDetailView when derived.kind === 'directional_touch' (WTI/Silver
// "(LOW)/(HIGH) hit $X"). These markets price P(price TOUCHES a level before expiry), not a
// settlement value — there is NO survival curve and NO implied median (forcing one was the
// bug). So this view shows what the data actually is: the IMPLIED RANGE (from the HIGH/LOW
// 50% crossovers) as a horizontal range bar, plus a touch-probability table. The TRUST layer
// (confidence, freshness, provenance + hash-verify) is identical to every other detail.
import { LifecycleChip } from '@/components/ui/StateChip';
import { LinkOut } from '@/components/ui/LinkOut';
import { canonicalizeRawInputs } from '@/core/fetch.js';
import { displayTitle, pointChange, touchNarrative, daysToExpiryLabel, barrierPathUncertainty, platformLabel } from '@/lib/format-detail.mjs';
import { TouchLadderChart } from '@/components/charts/TouchLadderChart';
import { ConfidenceBadges, ConfidenceBasisGroup } from './ConfidenceBasis';
import { VolumeCard } from './VolumeCard';
import { TouchProbabilityTable } from './TouchProbabilityTable';
import { HashVerify } from './HashVerify';
import { DetailFreshness } from './DetailFreshness';
import { PriceAge } from './PriceAge';
import { RefreshButton } from './RefreshButton';
import { TrendHistorySection, type HistoryUI } from './TrendHistory';
import type { MarketRecord, ServeBody, TouchPoint } from './market-record';
import { fmtDateTime, fmtRelative, fmtUsd, fmtUnit } from '@/lib/fmt.mjs';



/** FIX 1b: the settled touch label for a RESOLVED market — mirrors lib/compute.mjs's
 *  touchSettlementLabel exactly (same threshold, same join, same fallback phrase) so the banner
 *  and narrative agree with how the record itself would have described its own settlement. */
function resolvedTouchLabel(high: TouchPoint[], low: TouchPoint[], unit: string): string {
  const pfx = unit === '%' ? '' : '$';
  const hit = [
    ...high.filter((p) => p.prob >= 0.5).map((p) => `HIGH ${pfx}${p.level}${unit}`),
    ...low.filter((p) => p.prob >= 0.5).map((p) => `LOW ${pfx}${p.level}${unit}`),
  ];
  return hit.length ? `touched ${hit.join(', ')}` : 'neither level was touched';
}

export function TouchDetailView({ record, envelope, hist, addControl }: { record: MarketRecord; envelope: ServeBody; hist?: HistoryUI; addControl?: React.ReactNode }) {
  const s = record?.snapshot ?? {};
  const d = s?.derived ?? {};
  const asset = record?.asset ?? {};
  const lifecycleState: string = s?.lifecycle?.state ?? envelope?.lifecycle_state ?? 'OPEN';
  const isFinal = lifecycleState === 'RESOLVED';
  const conf = d.confidence ?? {};
  const fresh = d.freshness ?? {};
  const unit = d.unit ?? d.implied_range?.unit ?? '';
  const range = d.implied_range ?? {};
  const high = (d.high_series ?? []) as TouchPoint[];
  const low = (d.low_series ?? []) as TouchPoint[];
  const rawSha: string = s?.source?.raw_sha256 ?? '';
  const canonical = Array.isArray(s?.raw_inputs) ? canonicalizeRawInputs(s.raw_inputs) : '';
  const near = d.near_settlement === true && lifecycleState === 'OPEN'; // amber NEAR SETTLEMENT

  // Merge HIGH/LOW into one table keyed by level (descending — top of the range first).
  const byLevel = new Map<number, { level: number; high?: number; low?: number; vol?: number }>();
  for (const p of high) byLevel.set(p.level, { ...(byLevel.get(p.level) ?? { level: p.level }), high: p.prob, vol: p.volume });
  for (const p of low) byLevel.set(p.level, { ...(byLevel.get(p.level) ?? { level: p.level }), low: p.prob, vol: p.volume });
  const rows = [...byLevel.values()].sort((a, b) => b.level - a.level);
  const allLevels = [...high, ...low].map((p) => p.level);

  // v1 ITEM 1/5: the implied-range midpoint + its move over 30d/7d (from the lean history series).
  // A touch market has no median — the midpoint of the [low,high] band is the headline scalar.
  const lo = range.low ?? null, hi = range.high ?? null;
  const mid = lo != null && hi != null ? (lo + hi) / 2 : (hi ?? lo);
  const width = lo != null && hi != null ? hi - lo : null;
  // Increment 7: the barrier range's width as a fraction of the strike axis → PATH uncertainty.
  const axisSpan = allLevels.length ? Math.max(...allLevels) - Math.min(...allLevels) : null;
  const pathUncertainty = barrierPathUncertainty(width != null && axisSpan ? width / axisSpan : null);
  const pts = hist?.points ?? [];
  const daysHave = hist?.velocity?.days_have ?? 0;
  const midChange30 = daysHave >= 28 ? pointChange(pts, 30) : null;
  const midChange7 = daysHave >= 7 ? pointChange(pts, 7) : null;
  const signCls = (c: number | null) => c == null ? '' : c > 0 ? 'is-up' : c < 0 ? 'is-down' : '';
  // FIX 1: a RESOLVED touch market's settlement label — which levels were actually touched —
  // derived from the same high/low series the table renders (mirrors compute.mjs 1:1).
  const resolvedLabel = isFinal ? resolvedTouchLabel(high, low, unit) : null;

  return (
    <article className="detail-view" data-zone="detail-view" data-kind="directional_touch" data-market-id={envelope?.market_id} data-lifecycle={lifecycleState}>
      <header className="detail-head">
        <div>
          <h1 className="detail-title" data-field="title">{displayTitle(asset.name, envelope?.market_id)}</h1>
          <div className="detail-sub muted">
            {platformLabel(asset.platform)}{asset.resolves ? ` · resolves ${asset.resolves}` : ''}
            {/* FIX 1: a RESOLVED market omits the days-to-expiry segment — it no longer applies. */}
            {!isFinal && daysToExpiryLabel(asset.resolves) && <span data-field="days-to-expiry"> · {daysToExpiryLabel(asset.resolves)}</span>}
            {asset.market_url && <> · <LinkOut href={asset.market_url}>view market</LinkOut></>}
            <> · <span className="touch-tag">TOUCH MARKET</span></>
          </div>
        </div>
        <div className="detail-head-actions">
          {addControl}
          {envelope?.market_id && lifecycleState !== 'RESOLVED' && <RefreshButton slug={envelope.market_id} />}
          {near ? (
            <LifecycleChip state={lifecycleState} nearSettlement />
          ) : (
            <LifecycleChip state={lifecycleState} />
          )}
        </div>
      </header>

      {/* FIX 1: RESOLVED banner — the touch view had none, so a settled touch market read like a
          live one. Same JSX structure/classes as the binary/ladder banner. */}
      {isFinal && (
        <div className="detail-resolved" data-field="resolved-banner">
          <span className="detail-resolved-tag">RESOLVED</span>
          <span className="detail-resolved-band">{resolvedLabel ?? 'settled'}</span>
          <span className="detail-resolved-note faint">final record · served from cache, not re-pulled live</span>
        </div>
      )}

      {/* what a touch market IS — so the quant knows exactly what they're reading */}
      <p className="touch-explainer faint" data-field="touch-explainer">
        This is a <b>barrier-option</b> market: each leg prices the probability of the price
        <b> touching</b> a level before expiry. There is no implied median; the signal is the implied
        barrier range. <b>These prices reflect the probability of touching a barrier, not where the
        market expects the price to settle.</b>
      </p>

      {/* HEADLINE — the implied range */}
      <div className="detail-headline">
        <div className="detail-metric detail-metric-wide">
          <span className="label">Implied barrier range <span className="faint">({Math.round((range.confidence ?? 0.5) * 100)}% confidence)</span></span>
          <span className="detail-hero num" data-field="implied-range">{range.low_label ?? '—'} <span className="faint">–</span> {range.high_label ?? '—'}</span>
          <span className="detail-band faint">lower / upper 50% touch crossovers <PriceAge asOf={s.fetched_at} isFinal={isFinal} /></span>
        </div>
        <div className="detail-metric">
          <span className="label">Confidence</span>
          <ConfidenceBadges confidence={conf} />
        </div>
        <div className="detail-metric">
          <span className="label">Volume</span>
          <span className="detail-sec num" data-field="volume">{fmtUsd(d.total_volume, { digits: 0 })}</span>
          <span className="detail-band faint">cumulative, all-time</span>
        </div>
      </div>

      {/* TRUST BAND — identical to the ladder/binary detail (v1 ITEM 11 confidence checklist).
          Directly under the headline, BEFORE the range bar: every other view puts trust co-equal
          with the number ("can I trust this" reads before the chart), and touch was the one view
          that buried it below a full-height section. */}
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

      {/* TOUCH CHART — chance of touching each level, the implied range shaded (no CDF: there is no distribution) */}
      <section className="detail-section">
        <h2 className="detail-h2" data-field="barrier-range-heading">Implied barrier range</h2>
        <TouchLadderChart highPts={high} lowPts={low} unit={unit}
          range={{ low: range.low ?? null, high: range.high ?? null, lowLabel: range.low_label ?? '—', highLabel: range.high_label ?? '—' }} />
      </section>

      {/* KEY METRICS (v1 ITEMS 5 + 8) — the range midpoint with its 30d move + range width +
          volume, each with a plain-English sub-label. The midpoint is the touch headline scalar. */}
      <section className="detail-section" data-field="key-metrics">
        <h2 className="detail-h2">Key metrics</h2>
        <div className="detail-analytics">
          <div className="acard" data-field="pcard-midpoint">
            <div className="label">Range midpoint</div>
            <div className="acard-v">{fmtUnit(mid, unit)}</div>
            <div className={`acard-s ${signCls(midChange30)}`}>{midChange30 == null ? <span className="faint">no 30d history</span> : <>{fmtUnit(midChange30, unit, { sign: true })} · 30d</>}</div>
          </div>
          <div className="acard" data-field="pcard-width">
            <div className="label">Range width <span className="faint">· path uncertainty</span></div>
            {/* A one-sided range (an open "> $X" / "< $X" bound) has no finite width — say so honestly
                instead of a bare dash (the product's never-dashes principle). */}
            <div className="acard-v">{width != null ? fmtUnit(width, unit) : 'n/a'}</div>
            <div className="acard-s faint" data-field="range-width-interp">{
              width != null
                ? (pathUncertainty ? `${pathUncertainty.label} — ${pathUncertainty.detail}` : 'upper − lower bound')
                : `open-ended ${lo == null ? 'lower' : 'upper'} bound — no finite width`
            }</div>
          </div>
          <VolumeCard liquidity={d.liquidity} allTimeVolume={d.total_volume} />
        </div>
      </section>

      {/* NARRATIVE (v1 ITEM 1) — the implied range + midpoint move + confidence, built display-side;
          Δ sentences omit gracefully when history is absent (never a dash). */}
      <p className="detail-narrative" data-field="narrative">{`${touchNarrative({ lowLabel: range.low_label ?? '', highLabel: range.high_label ?? '', midChange30, midChange7, unit, reliabilityTier: conf.reliability?.tier ?? null, liquidityTier: conf.liquidity?.tier ?? null, resolves: asset.resolves ?? null, resolvedLabel }) || d.narrative || ''}${hist?.synthesis ? ` ${hist.synthesis}` : ''}`}</p>

      {/* TOUCH PROBABILITY TABLE — P(touch ≥) for HIGH legs, P(touch ≤) for LOW legs. Near
          settlement (Bug B) it shows the active range only with a "show all" toggle; otherwise
          consecutive all-zero levels collapse into one "N levels at 0%" row. */}
      {rows.length > 0 && (
        <section className="detail-section">
          <h2 className="detail-h2">Touch probabilities <span className="faint">· current snapshot</span> <PriceAge asOf={s.fetched_at} isFinal={isFinal} /></h2>
          <TouchProbabilityTable rows={rows} near={near} unit={unit} resolves={asset.resolves ?? null} />
        </section>
      )}

      {/* TREND & HISTORY — P(touch) probability lines when the series is available (Bug 3: the
          chart plots touch probabilities, not the barrier price); the velocity/dispersion cards
          above it still track the range-midpoint headline scalar. Falls back to the midpoint
          single line (labelled as such) when the series can't be derived. */}
      {hist && <TrendHistorySection hist={hist} unit={unit} label={hist.series ? 'Touch probability' : 'Range midpoint'} />}

      <details className="detail-method">
        <summary>How these numbers are computed (methodology v{record.methodology_version ?? '—'})</summary>
        <ul>
          <li><b>Touch market</b>: each leg prices P(price touches a level before expiry) — a HIGH leg is P(touch ≥ level), a LOW leg is P(touch ≤ level). These are not points on a settlement distribution, so there is no implied median or CDF.</li>
          <li><b>Implied range</b>: the lower bound is where the LOW series crosses 50% (50% chance of breaking below); the upper bound is where the HIGH series crosses 50% (50% chance of breaking above). A bound shown as &ldquo;&lt; $X&rdquo; / &ldquo;&gt; $X&rdquo; means the crossover falls outside the quoted strike ladder.</li>
          <li><b>Confidence</b> = worst of {'{'}bid-ask spread, volume, last-trade fallback{'}'}; reasons shown above. <b>Provenance</b>: raw inputs + a re-verifiable sha256 (button above).</li>
        </ul>
      </details>
    </article>
  );
}
