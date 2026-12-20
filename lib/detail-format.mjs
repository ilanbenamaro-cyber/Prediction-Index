// lib/detail-format.mjs — PURE, client-safe strings for the market detail cards (PR 3.6, CQ P2-9): the settled
// band of a resolved ladder, the four market-analytics cards and their synthesis line, and the history Velocity /
// Dispersion cards. Moved out of components/zones/MarketDetailView.tsx and TrendHistory.tsx unchanged in output.
//
// Rule from now on (PR 3.6, CQ P2-9): TSX only maps booleans and strings a format module computed. Number and date
// primitives come from lib/fmt.mjs; a format module (this one, format-detail, narrative-format, …) builds the
// strings and makes every display decision (tone, wording, what is shown); the component lays them out.
import { fmtPp, fmtPct, fmtUnit, fmtDec } from './fmt.mjs';
import { isProbKind } from './deadline-cdf-format.mjs';

const pfxOf = (unit) => (unit === '%' ? '' : '$'); // percent buckets carry no '$' prefix

function yesNoBounds(outcome) {
  const yes = outcome.filter((o) => o.outcome === 'Yes').map((o) => o.threshold);
  const no = outcome.filter((o) => o.outcome === 'No').map((o) => o.threshold);
  return { lastYes: yes.length ? Math.max(...yes) : null, firstNo: no.length ? Math.min(...no) : null };
}

/** The realized band from a RESOLVED outcome ladder: highest Yes → first No; null when nothing settled. */
export function resolvedBand(outcome, unit) {
  if (!Array.isArray(outcome) || outcome.length === 0) return null;
  const { lastYes, firstNo } = yesNoBounds(outcome);
  const p = pfxOf(unit);
  if (lastYes != null && firstNo != null) {
    // UI twin of lib/resolved-record.mjs's ladderSettlementLabel: lastYes >= firstNo means the settled outcomes are
    // NOT a simple ascending survival step (a two-sided structure the shape classifier missed) — asserting a range
    // there would read backwards, so fall back to an honest non-specific statement.
    if (lastYes < firstNo) return `settled in ${p}${lastYes}–${firstNo}${unit}  (>${p}${lastYes}${unit} Yes · >${p}${firstNo}${unit} No)`;
    return 'settled (see per-threshold outcomes for the exact settlement pattern)';
  }
  if (lastYes != null) return `settled above ${p}${lastYes}${unit}`;
  if (firstNo != null) return `settled below ${p}${firstNo}${unit}`;
  return null;
}

/** Bug C: the concise settled-range label for a RESOLVED ladder's resolution card ("Settled: $2.0–2.2T range"). */
export function settledRangeLabel(outcome, unit) {
  if (!Array.isArray(outcome) || outcome.length === 0) return 'settled';
  const { lastYes, firstNo } = yesNoBounds(outcome);
  const p = pfxOf(unit);
  if (lastYes != null && firstNo != null) return `Settled: ${p}${lastYes}–${firstNo}${unit} range`;
  if (lastYes != null) return `Settled above ${p}${lastYes}${unit}`;
  if (firstNo != null) return `Settled below ${p}${firstNo}${unit}`;
  return 'settled';
}

/**
 * v1 ITEM 8: the four analytics cards (label / value / sub) and the synthesis line tying them together; null when
 * the record carries no analytics (the page says "Requires history — collecting").
 * @returns {{ cards: {l: string, v: string, s: string}[], synthesis: string } | null}
 */
export function analyticsCards(analytics, unit) {
  if (!analytics) return null;
  const sh = analytics.shape ?? {};
  const di = analytics.dispersion ?? {};
  const ve = analytics.velocity ?? {};
  const shapeWord = sh.skew_bowley == null ? null : sh.skew_bowley > 0.1 ? 'right-skewed' : sh.skew_bowley < -0.1 ? 'left-skewed' : '~symmetric';
  const skew =
    shapeWord == null
      ? '—'
      : `${shapeWord === 'right-skewed' ? 'right (upside)' : shapeWord === 'left-skewed' ? 'left (downside)' : '~symmetric'} (${fmtDec(sh.skew_bowley)})`;
  const consensusWord = sh.entropy == null ? null : sh.entropy < 0.5 ? 'tight consensus' : sh.entropy < 0.78 ? 'moderate consensus' : 'wide field';
  const consensus = consensusWord == null ? '—' : `${sh.entropy < 0.5 ? 'tight' : sh.entropy < 0.78 ? 'moderate' : 'wide'} (${fmtDec(sh.entropy)})`;
  const massLabel = sh.dominant_bucket?.label ?? null;
  const disp = di.trend ? `${di.trend} · width ${fmtUnit(di.iqr_width, unit)}` : 'collecting';
  const bandWord = di.trend === 'converging' ? 'narrowing' : di.trend === 'diverging' ? 'widening' : di.trend ? 'steady' : null;
  const drift = ve.drift_30d_annualized != null ? `${fmtUnit(ve.drift_30d_annualized, unit, { sign: true })}/yr (30d)` : null;
  const cards = [
    { l: 'Distribution shape', v: skew, s: `Bowley skew → ${shapeWord ?? 'unknown'}${sh.fat_tail != null ? ` (${fmtDec(sh.fat_tail)}×)` : ''}` },
    {
      l: 'Consensus (entropy)',
      v: consensus,
      s: `${sh.entropy != null && sh.entropy < 0.5 ? 'lo = market agrees' : 'hi = market uncertain'}${massLabel ? ` · mass ${massLabel}` : ''}`,
    },
    {
      l: 'Dispersion (25–75 band)',
      v: disp,
      s: di.trend === 'converging' ? 'narrowing → growing certainty' : di.trend === 'diverging' ? 'widening → growing uncertainty' : 'requires ≥30 days',
    },
    { l: 'Velocity', v: ve.acceleration ?? 'collecting', s: drift ? `median drift ${drift}` : 'requires ≥7 days' },
  ];
  // mirrors v1's summary line: "[consensus]; [shape]; mass centred on $A–$B; band […]"
  const synthesis = [consensusWord, shapeWord, massLabel ? `mass centred on ${massLabel}` : null, bandWord ? `band ${bandWord}` : null]
    .filter(Boolean)
    .join('; ');
  return { cards, synthesis };
}

/**
 * Velocity (7d) card: rate/direction of the headline value, or an explicit "Collecting" state below the minimum.
 * @returns {{ value: string, sub: string }}
 */
export function velocityCard(v, unit) {
  const isProb = isProbKind(v?.kind);
  // percent-DENOMINATED value ladders carry no '$' (fmtUnit)
  const mag = (m) => (isProb ? fmtPp(m) : fmtUnit(m, unit, { sign: true }));
  if (v?.status === 'collecting') return { value: 'Collecting', sub: `${v.days_have ?? 0}/${v.days_needed ?? 7} days · populates at 7` };
  if (v?.status === 'ok' && v.jump?.hasRecentJump && v.jump.jumpMagnitude != null) {
    // Increment 4: a recent jump — report convergence/volatility, not a misleading "rising fast".
    const j = v.jump;
    const sigma = isProb ? fmtPp(j.postJumpStdDev ?? 0, { sign: false }) : fmtUnit(j.postJumpStdDev ?? 0, unit);
    return {
      value: j.stable ? 'converged' : 'volatile',
      sub: j.stable
        ? `jumped ${mag(j.jumpMagnitude)} on ${j.jumpDate} · stable since (σ=${sigma})`
        : `moved ${mag(j.jumpMagnitude)} on ${j.jumpDate} · direction unclear`,
    };
  }
  if (v?.status === 'ok') {
    // FIX 6c: the trend WORD is the fitted regression slope's direction; "fitted trend ·" says which measurement.
    const ch = v.change ?? 0;
    return { value: v.trend ?? '—', sub: `fitted trend · ${isProb ? fmtPp(ch) : fmtUnit(ch, unit, { sign: true })} over ${v.period ?? '7d'}` };
  }
  return { value: '—', sub: '' };
}

/**
 * Dispersion (30d) card: how the 50% band has moved; collecting below the minimum; n/a for binary/touch.
 * @returns {{ value: string, sub: string }}
 */
export function dispersionCard(d, unit) {
  if (d?.status === 'not_applicable') return { value: 'n/a', sub: 'no settlement distribution' };
  if (d?.status === 'collecting') return { value: 'Collecting', sub: `${d.days_have ?? 0}/${d.days_needed ?? 30} days · populates at 30` };
  if (d?.status === 'ok') {
    return { value: d.direction ?? '—', sub: `IQR ${fmtPct(d.change_pct ?? 0, { sign: true, floor: false })} · width ${fmtUnit(d.current_width, unit)} (30d)` };
  }
  return { value: '—', sub: '' };
}
