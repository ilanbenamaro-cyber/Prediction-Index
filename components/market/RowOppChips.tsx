// components/market/RowOppChips.tsx — the G/S chips on a market table row (PR 5.4): each links to the opportunity that
// trades the row, so rows and opportunities link both ways (the side panel links back, lib/market-opps-format.mjs).
// Kept apart from MarketView.tsx so the shape views can import it without an import cycle.
import Link from 'next/link';
import { KindBadge } from '@/components/ui/KindBadge';
import { ResolutionChip } from '@/components/ui/StateChip';

/** `res`: the row market's UMA flag (PR 6.4), set when the opportunity's leg on this row carries one. */
export type RowChip = { key: string; kind: 'guaranteed' | 'statistical'; href: string; title: string; res?: string };
/** What a shape view needs from the market's opportunities: the phone strip and the chips per table row. */
export interface MarketOppsUI {
  strip: React.ReactNode;
  byRow: Record<string, RowChip[]>;
}

export function RowOppChips({ chips }: { chips?: RowChip[] }) {
  if (!chips?.length) return null;
  return (
    <span className="row-opps" data-field="row-opps">
      {chips.map((c) => (
        <Link key={c.key} href={c.href} className="row-opp" title={c.title} aria-label={`Open ${c.title}`}>
          <KindBadge kind={c.kind} short />
        </Link>
      ))}
      <ResolutionChip status={chips.find((c) => c.res)?.res} />
    </span>
  );
}
