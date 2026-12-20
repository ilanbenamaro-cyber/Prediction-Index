// components/market/MarketView.tsx — ONE market view for /markets?m= and /watchlist?m= (PR 5.4, VX P1-11): the
// detail beside "Opportunities in this market", the same on both routes (the watchlist route only adds its rail).
//
// MarketPage (./MarketPage.tsx) is the async data boundary (the authoritative serve via lib/detail-data.mjs and the one cached
// opportunities list, read in parallel); MarketView only lays out what it is given, so the UI gallery renders the very
// same component from fixtures. The opportunities and the table rows link both ways (lib/market-opps-format.mjs): a
// row an opportunity trades carries a G/S chip, and each opportunity links back to its rows. On a phone the side
// panel moves to the bottom, so a "N opportunities in this market" strip sits under the hero (VX P1-9).
import Link from 'next/link';
import { MarketDetailView, type DetailProps } from '@/components/zones/MarketDetailView';
import { MarketOpportunitiesCard, type RowLinks } from '@/components/opportunities/MarketOpportunities';
import { KindBadge } from '@/components/ui/KindBadge';
import type { MarketOppsUI, RowChip } from './RowOppChips';
import { sidebarLines } from '@/lib/opportunities-format.mjs';
import { marketRows } from '@/lib/format-detail.mjs';
import { rowOppLinks, oppHref, oppStripLabel } from '@/lib/market-opps-format.mjs';
import type { sidebarState } from '@/lib/opportunities-view.mjs';
import type { Item } from '@/components/opportunities/Opportunities';

type OppState = ReturnType<typeof sidebarState>;

/** Phone only (CSS): the market's opportunities right under the hero, collapsed to one line. */
function OppStrip({ items }: { items: Item[] }) {
  const label = oppStripLabel(items.length);
  if (!label) return null;
  const lines = sidebarLines(items);
  return (
    <details className="mkt-strip" data-field="opp-strip">
      <summary>
        <span className="mkt-strip-kinds" aria-hidden="true">
          {items.slice(0, 3).map((it) => (
            <KindBadge key={it.key} kind={it.kind} short />
          ))}
        </span>
        {label}
      </summary>
      <ul className="mkt-strip-list">
        {items.map((it, i) => (
          <li key={it.key}>
            <Link href={oppHref(it)} className="mkt-opp">
              <KindBadge kind={it.kind} short />
              <span className="mkt-opp-trade num">{lines[i]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The two-way links for a loaded market: chips per row for the detail, rows per opportunity for the side panel. */
export function marketOppsUI(record: DetailProps['record'], st: OppState): { ui: MarketOppsUI; rowLinks: RowLinks } {
  const items = (st.state === 'list' ? st.items : []) as Item[];
  const { byRow, byItem } = rowOppLinks(marketRows(record), items);
  return { ui: { strip: <OppStrip items={items} />, byRow: byRow as Record<string, RowChip[]> }, rowLinks: byItem };
}

/** The layout both routes and the gallery share: detail (main) beside its opportunities (side). */
export function MarketView({ slug, detail, opps, retryHref }: { slug: string; detail: DetailProps; opps: OppState; retryHref?: string }) {
  const { ui, rowLinks } = marketOppsUI(detail.record, opps);
  return (
    <div className="mkt-layout" data-zone="market-view">
      <div className="mkt-main">
        <MarketDetailView {...detail} opps={ui} />
      </div>
      <MarketOpportunitiesCard slug={slug} st={opps} rowLinks={rowLinks} retryHref={retryHref} />
    </div>
  );
}
