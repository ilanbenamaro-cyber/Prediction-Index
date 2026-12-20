// app/(app)/markets/page.tsx — a market page (D31): ?m=<event slug> renders the ONE market view (components/market,
// PR 5.4: the same view /watchlist?m= renders, minus the rail): today's verified detail beside "Opportunities in this
// market", the two linked both ways. Without ?m= it is a landing page: search hint + the markets that have
// opportunities right now. With ?m= the tab title is the market's gamma title, from the same per-request serve the
// view renders (lib/detail-deps.ts wraps it in React cache()).
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DETAIL_DEPS } from '@/lib/detail-deps';
import { marketTitle, TITLES } from '@/lib/page-titles.mjs';
import { marketTitle as headingOf } from '@/lib/format-detail.mjs';
import { DetailSkeleton } from '@/components/zones/MarketDetailView';
import { MarketPage } from '@/components/market/MarketPage';
import { readOpportunities } from '@/lib/opportunities-read.mjs';
import { loadOpportunities, landingState, MARKET_FILTERS } from '@/lib/opportunities-view.mjs';
import { MarketsLanding } from '@/components/opportunities/MarketOpportunities';

export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<{ m?: string }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { m } = await searchParams;
  if (!m) return { title: TITLES.markets };
  // a throw falls back to the generic title: MarketPage awaits the same memoized serve and renders the failure itself
  const res = await DETAIL_DEPS.serve(m).catch(() => null);
  if (res?.status === 404) return { title: TITLES.notFound };
  return { title: res?.status === 200 && res.body?.record ? marketTitle(res.body.record, m, headingOf(res.body.record, m)) : TITLES.market };
}

export default async function MarketsPage({ searchParams }: Props) {
  const { m } = await searchParams;
  if (m) {
    return (
      <Suspense key={m} fallback={<DetailSkeleton />}>
        <MarketPage id={m} retryHref={`/markets?m=${encodeURIComponent(m)}`} />
      </Suspense>
    );
  }
  // The landing filters the SAME cached list as every market page (lib/opportunities-read.mjs, 30 s). A read error
  // renders ErrorState with a ref, never "None right now".
  return <MarketsLanding st={landingState(await loadOpportunities(readOpportunities, { filters: MARKET_FILTERS, context: 'markets landing' }))} />;
}
