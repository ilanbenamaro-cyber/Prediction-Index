// components/zones/ConfidenceBasis.tsx — the confidence basis as a tier-marked CHECKLIST of
// conditions, not a failure log. For HIGH the stored reasons ARE the passing conditions (✓); MEDIUM
// marks caveats (·); LOW marks the conditions that failed (✗). The reason TEXT stays pipeline-
// generated — the display only reframes presentation by tier. Renders nothing when there are no
// reasons.
//
// Confidence is now TWO independent dimensions — RELIABILITY (is the number trustworthy) and
// LIQUIDITY (can you transact). ConfidenceBasisGroup renders one labelled basis row per dimension;
// ConfidenceBadges renders the headline two-badge cell. A missing dimension (legacy pre-0010 data)
// renders "—", never a fabricated tier.
//
// FIX 3: the mark is PER-REASON, not per-dimension. The pipeline's reason vocabulary uses
// "moderate …" as its MEDIUM wording and "market resolved — …" as purely informational — under a
// worst-of LOW dimension those specific reasons are NOT failures, so marking them ✗ alongside a
// real failing reason reads as a false failure. A reason matching /^(moderate |market resolved)/
// always gets the caveat mark '·', regardless of the dimension's tier; every other reason keeps
// the dimension mark. The glyph's SHAPE carries the tier (✓ / ✗ / ·), in neutral text (ruling R3:
// confidence is never green, amber or red), and the reasons render as one plain separated line.
// The headline cell is two neutral ConfidenceMeters (●●○ + "Reliability: medium").

import type { Confidence, ConfidenceDimension } from './market-record';
import { ConfidenceMeter } from '@/components/ui/ConfidenceMeter';

// Reasons that are caveats/informational, never a "failure", no matter which tier they render
// under — a worst-of LOW dimension must not paint these ✗.
const CAVEAT_REASON = /^(moderate |market resolved)/;

const MARK_CLASS: Record<string, string> = { '✓': '', '✗': '', '·': 'muted' };
const MARK_SR: Record<string, string> = { '✓': 'met: ', '✗': 'not met: ', '·': 'note: ' };

export function ConfidenceBasis({ reasons, tier, label = 'Confidence basis', field }:
  { reasons?: string[] | null; tier?: string | null; label?: string; field?: string }) {
  if (!Array.isArray(reasons) || reasons.length === 0) return null;
  const dimMark = tier === 'high' ? '✓' : tier === 'low' ? '✗' : '·';
  return (
    <div className="trust-reasons" data-field={field ?? 'confidence-basis'}>
      <span className="label">{label}</span>
      {reasons.map((r, i) => {
        const mark = CAVEAT_REASON.test(r) ? '·' : dimMark;
        return (
          <span key={i} className="trust-reason">
            <span className={`trust-mark ${MARK_CLASS[mark]}`} aria-hidden="true">{mark}</span>{' '}
            <span className="sr-only">{MARK_SR[mark]}</span>{r}
          </span>
        );
      })}
    </div>
  );
}

/** Both basis rows (reliability + liquidity), each labelled with its own tier marks. Renders nothing
 *  when neither dimension carries reasons. */
export function ConfidenceBasisGroup({ confidence }: { confidence?: Confidence | null }) {
  const rel = confidence?.reliability, liq = confidence?.liquidity;
  if (!rel?.reasons?.length && !liq?.reasons?.length) return null;
  return (
    <>
      <ConfidenceBasis reasons={rel?.reasons} tier={rel?.tier} label="Reliability basis" field="reliability-basis" />
      <ConfidenceBasis reasons={liq?.reasons} tier={liq?.tier} label="Liquidity basis" field="liquidity-basis" />
    </>
  );
}

function Meter({ dim, label, field }: { dim?: ConfidenceDimension | null; label: 'Reliability' | 'Liquidity'; field: string }) {
  return (
    <span className="detail-conf-badge" data-field={field}>
      <ConfidenceMeter dimension={label} tier={dim?.tier ?? null} field={`${field}-tier`} title={dim?.score != null ? `score ${dim.score}` : undefined} />
    </span>
  );
}

/** The headline confidence cell: two stacked neutral meters, reliability + liquidity. */
export function ConfidenceBadges({ confidence }: { confidence?: Confidence | null }) {
  return (
    <span className="detail-conf-split" data-field="confidence">
      <Meter dim={confidence?.reliability} label="Reliability" field="reliability" />
      <Meter dim={confidence?.liquidity} label="Liquidity" field="liquidity" />
    </span>
  );
}
