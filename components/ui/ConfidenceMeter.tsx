// components/ui/ConfidenceMeter.tsx — confidence (D14: reliability or liquidity) as a NEUTRAL three-step meter plus
// words, e.g. ●●○ "Reliability: medium" (ruling R3; VX P1-4: green "HIGH" read as "guaranteed"). The segments are
// decorative; the text is always in the accessibility tree (visually hidden in the compact form). An unrated dimension
// (legacy rows) shows no filled segment and says "not rated", never a guessed tier.
import { SrOnly } from './SrOnly';

export type Tier = 'high' | 'medium' | 'low';
const STEPS: Record<Tier, number> = { low: 1, medium: 2, high: 3 };

export function confidenceText(dimension: string, tier: string | null | undefined): string {
  return `${dimension}: ${tier && tier in STEPS ? tier : 'not rated'}`;
}

export function ConfidenceMeter({
  dimension,
  tier,
  compact = false,
  field,
  title,
}: {
  dimension: 'Reliability' | 'Liquidity';
  tier: string | null | undefined;
  compact?: boolean;
  field?: string;
  title?: string;
}) {
  const known = tier != null && tier in STEPS;
  const on = known ? STEPS[tier as Tier] : 0;
  const text = confidenceText(dimension, tier);
  return (
    <span className={`conf-meter${compact ? ' is-compact' : ''}`} data-field={field ?? 'confidence-meter'} data-tier={known ? tier : 'none'} title={title}>
      <span className="conf-meter-segs" aria-hidden="true">
        {[1, 2, 3].map((i) => (
          <i key={i} className={i <= on ? 'is-on' : undefined} />
        ))}
      </span>
      {compact ? <SrOnly>{text}</SrOnly> : <span className="conf-meter-text">{text}</span>}
    </span>
  );
}
