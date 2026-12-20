// components/opportunities/MarketOpportunities.tsx — the market page's "Opportunities in this market" card and the
// /markets landing body (PR 5.0: split out of app/(app)/markets/page.tsx so the UI gallery renders them from fixtures).
// Both take a state from lib/opportunities-view.mjs (sidebarState / landingState over the one cached list): a read
// error renders ErrorState with a ref, never "None right now".
import Link from 'next/link';
import { sidebarLines } from '@/lib/opportunities-format.mjs';
import { OPPS_ERROR_TITLE, type sidebarState, type landingState } from '@/lib/opportunities-view.mjs';
import { polymarketUrl } from '@/lib/screener-format.mjs';
import { type Item } from '@/components/opportunities/Opportunities';
import { KindBadge } from '@/components/ui/KindBadge';
import { ResolutionChip } from '@/components/ui/StateChip';
import { LinkOut } from '@/components/ui/LinkOut';
import { ErrorState } from '@/components/ui/ErrorState';
import { oppHref, rowAnchor } from '@/lib/market-opps-format.mjs';

/** Rows each opportunity trades, by item key (lib/market-opps-format.mjs rowOppLinks byItem). */
export type RowLinks = Record<string, string[]>;

export function MarketOpportunitiesCard({
  slug,
  st,
  rowLinks = {},
  retryHref,
}: {
  slug: string;
  st: ReturnType<typeof sidebarState>;
  rowLinks?: RowLinks;
  retryHref?: string;
}) {
  return (
    <aside className="mkt-side" data-field="market-opportunities" aria-labelledby="mkt-side-title">
      <div className="mkt-side-card">
        <h2 className="mkt-side-title" id="mkt-side-title">
          Opportunities in this market
        </h2>
        {st.state === 'error' ? (
          <ErrorState title={OPPS_ERROR_TITLE} errorRef={st.ref} retryHref={retryHref ?? `/markets?m=${encodeURIComponent(slug)}`} />
        ) : st.state === 'empty' ? (
          <div className="muted">None right now. Edges and calibration signals for this market appear here when they open.</div>
        ) : (
          (() => {
            const items = st.items as Item[];
            const lines = sidebarLines(items);
            return items.map((it, i) => {
              const rows = rowLinks[it.key] ?? [];
              return (
                <div key={it.key} className="mkt-opp-item">
                  <Link href={oppHref(it)} className="mkt-opp" data-field="market-opp">
                    <KindBadge kind={it.kind} short />
                    <span className="mkt-opp-trade num">{lines[i]}</span>
                  </Link>
                  <ResolutionChip status={it.resolution} />
                  {rows.length > 0 && (
                    <a className="mkt-opp-rows" href={`#${rowAnchor(rows[0])}`} data-field="opp-rows">
                      {rows.length === 1 ? 'Show its row in the table' : `Show its ${rows.length} rows in the table`}
                    </a>
                  )}
                </div>
              );
            });
          })()
        )}
        <LinkOut className="mkt-pm" href={polymarketUrl(slug) ?? '#'}>
          Open on Polymarket
        </LinkOut>
      </div>
    </aside>
  );
}

export function MarketsLanding({ st }: { st: ReturnType<typeof landingState> }) {
  return (
    <div className="page-inner">
      <h1 className="page-title">Markets</h1>
      <p className="muted">
        Search any Polymarket market with the search box above (⌘K). Every market page shows verified prices, confidence, history and any opportunities in it.
      </p>
      <div className="opp-sec-head" style={{ marginTop: 'var(--sp-6)' }}>
        <span>Markets with opportunities right now</span>
      </div>
      {st.state === 'error' ? (
        <ErrorState title={OPPS_ERROR_TITLE} errorRef={st.ref} retryHref="/markets" />
      ) : st.state === 'empty' ? (
        <div className="opp-empty muted">None right now.</div>
      ) : (
        <div className="mkt-list">
          {st.markets.map((x) => (
            <Link key={x.slug} href={`/markets?m=${encodeURIComponent(x.slug)}`} className="mkt-list-row">
              <span>{x.title}</span>
              <span className="muted">
                {x.n} opportunit{x.n === 1 ? 'y' : 'ies'}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
