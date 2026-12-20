// app/(app)/markets/page.tsx — a market page (D31): today's verified detail (probed serve, ?m=<event slug>) beside
// "Opportunities in this market", so markets and opportunities link both ways. Without ?m= it is a landing page:
// search hint + the markets that have opportunities right now. With ?m= the tab title is the market's gamma title,
// from the same per-request serve DetailData renders (lib/detail-deps.ts wraps it in React cache()).
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DETAIL_DEPS } from '@/lib/detail-deps';
import { marketTitle, TITLES } from '@/lib/page-titles.mjs';
import { DetailData, DetailSkeleton } from '@/components/zones/MarketDetailView';
import { readOpportunities } from '@/lib/opportunities-read.mjs';
import { loadOpportunities, landingState, sidebarState, MARKET_FILTERS } from '@/lib/opportunities-view.mjs';
import { MarketOpportunitiesCard, MarketsLanding } from '@/components/opportunities/MarketOpportunities';

export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<{ m?: string }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { m } = await searchParams;
  if (!m) return { title: TITLES.markets };
  // a throw falls back to the generic title: DetailData awaits the same memoized serve and renders the failure itself
  const res = await DETAIL_DEPS.serve(m).catch(() => null);
  if (res?.status === 404) return { title: TITLES.notFound };
  return { title: res?.status === 200 && res.body?.record ? marketTitle(res.body.record, m) : TITLES.market };
}

// The landing and every market sidebar filter the SAME cached list (lib/opportunities-read.mjs, 30 s): no
// event-scoped second query path. A read error renders ErrorState with a ref, never "None right now".
const marketView = (context: string) => loadOpportunities(readOpportunities, { filters: MARKET_FILTERS, context });

async function MarketOpportunities({ slug }: { slug: string }) {
  return <MarketOpportunitiesCard slug={slug} st={sidebarState(await marketView(`market sidebar ${slug}`), slug)} />;
}

export default async function MarketsPage({ searchParams }: Props) {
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
