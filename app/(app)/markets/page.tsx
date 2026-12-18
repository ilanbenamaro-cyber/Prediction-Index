// app/(app)/markets/page.tsx — a market page (D31): today's verified detail (probed serve, ?m=<event slug>) beside
// "Opportunities in this market", so markets and opportunities link both ways. Without ?m= it is a landing page:
// search hint + the markets that have opportunities right now.
import Link from 'next/link';
import { Suspense } from 'react';
import { DetailData, DetailSkeleton } from '@/components/zones/MarketDetailView';
import { readOpportunities } from '@/lib/opportunities-read.mjs';
import { sidebarLines } from '@/lib/opportunities-format.mjs';
import { loadOpportunities, landingState, sidebarState, MARKET_FILTERS, OPPS_ERROR_TITLE } from '@/lib/opportunities-view.mjs';
import { polymarketUrl } from '@/lib/screener-format.mjs';
import { Badge, type Item } from '@/components/opportunities/Opportunities';
import { ErrorState } from '@/components/ui/ErrorState';

export const dynamic = 'force-dynamic';

// The landing and every market sidebar filter the SAME cached list (lib/opportunities-read.mjs, 30 s): no
// event-scoped second query path. A read error renders ErrorState with a ref, never "None right now".
const marketView = (context: string) => loadOpportunities(readOpportunities, { filters: MARKET_FILTERS, context });

async function MarketOpportunities({ slug }: { slug: string }) {
  const st = sidebarState(await marketView(`market sidebar ${slug}`), slug);
  return (
    <aside className="mkt-side" data-field="market-opportunities">
      <div className="mkt-side-card">
        <div className="mkt-side-title">Opportunities in this market</div>
        {st.state === 'error' ? <ErrorState title={OPPS_ERROR_TITLE} errorRef={st.ref} retryHref={`/markets?m=${encodeURIComponent(slug)}`} />
          : st.state === 'empty' ? <div className="muted">None right now. Edges and calibration signals for this market appear here when they open.</div>
          : (() => { const items = st.items as Item[]; const lines = sidebarLines(items); return items.map((it, i) => (
            <Link key={it.key} href={`/?open=${encodeURIComponent(it.key)}&small=1`} className="mkt-opp" data-field="market-opp">
              <Badge kind={it.kind} short />
              <span className="mkt-opp-trade num">{lines[i]}</span>
            </Link>
          )); })()}
        <a className="mkt-pm" href={polymarketUrl(slug) ?? '#'} target="_blank" rel="noopener noreferrer">Open on Polymarket ↗</a>
      </div>
    </aside>
  );
}

export default async function MarketsPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams;
  if (m) {
    return (
      <div className="mkt-layout">
        <div className="mkt-main">
          <Suspense key={m} fallback={<DetailSkeleton />}>
            <DetailData id={m} />
          </Suspense>
        </div>
        <Suspense fallback={<aside className="mkt-side"><div className="mkt-side-card muted">Loading opportunities…</div></aside>}>
          <MarketOpportunities slug={m} />
        </Suspense>
      </div>
    );
  }

  const st = landingState(await marketView('markets landing'));

  return (
    <div className="page-inner">
      <h1 className="page-title">Markets</h1>
      <p className="muted">Search any Polymarket market with the search box above (⌘K). Every market page shows verified prices, confidence, history and any opportunities in it.</p>
      <div className="opp-sec-head" style={{ marginTop: 'var(--sp-6)' }}><span>Markets with opportunities right now</span></div>
      {st.state === 'error' ? <ErrorState title={OPPS_ERROR_TITLE} errorRef={st.ref} retryHref="/markets" />
        : st.state === 'empty' ? <div className="opp-empty muted">None right now.</div> : (
        <div className="mkt-list">
          {st.markets.map((x) => (
            <Link key={x.slug} href={`/markets?m=${encodeURIComponent(x.slug)}`} className="mkt-list-row">
              <span>{x.title}</span><span className="muted">{x.n} opportunit{x.n === 1 ? 'y' : 'ies'}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
