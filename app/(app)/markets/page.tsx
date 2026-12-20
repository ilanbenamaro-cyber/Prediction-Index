// app/(app)/markets/page.tsx — a market page (D31): today's verified detail (probed serve, ?m=<event slug>) beside
// "Opportunities in this market", so markets and opportunities link both ways. Without ?m= it is a landing page:
// search hint + the markets that have opportunities right now.
import { Suspense } from 'react';
import { DetailData, DetailSkeleton } from '@/components/zones/MarketDetailView';
import { readOpportunities } from '@/lib/opportunities-read.mjs';
import { loadOpportunities, landingState, sidebarState, MARKET_FILTERS } from '@/lib/opportunities-view.mjs';
import { MarketOpportunitiesCard, MarketsLanding } from '@/components/opportunities/MarketOpportunities';

export const dynamic = 'force-dynamic';

// The landing and every market sidebar filter the SAME cached list (lib/opportunities-read.mjs, 30 s): no
// event-scoped second query path. A read error renders ErrorState with a ref, never "None right now".
const marketView = (context: string) => loadOpportunities(readOpportunities, { filters: MARKET_FILTERS, context });

async function MarketOpportunities({ slug }: { slug: string }) {
  return <MarketOpportunitiesCard slug={slug} st={sidebarState(await marketView(`market sidebar ${slug}`), slug)} />;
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

  return <MarketsLanding st={landingState(await marketView('markets landing'))} />;
}
