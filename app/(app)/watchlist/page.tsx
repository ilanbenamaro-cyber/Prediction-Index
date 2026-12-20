// app/(app)/watchlist/page.tsx — the watchlist (the pre-D31 home): rail of watched markets + the selected market in the
// ONE market view /markets?m= uses (components/market, PR 5.4: same detail, same opportunities panel). Reads
// ?m=<market_id> server-side and runs the authoritative probed serve for that market (2c.3); the fetch is suspended
// (keyed by m) so a skeleton streams while the resolution probe runs.
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TITLES } from '@/lib/page-titles.mjs';
import { createClient } from '@/lib/supabase/server';
import { WatchlistRail } from '@/components/zones/WatchlistRail';
import { DetailEmpty, DetailSkeleton } from '@/components/zones/MarketDetailView';
import { MarketPage } from '@/components/market/MarketPage';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: TITLES.watchlist };

export default async function WatchlistPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams;
  const supabase = await createClient();
  // The user's orgs (RLS-scoped) drive the rail's Personal/Org toggle.
  const { data: orgRows } = await supabase.from('organizations').select('id, name');
  const orgs = (orgRows ?? []).map((o) => ({ id: o.id as string, name: (o.name as string) ?? 'Org' }));
  return (
    <div className="wl-split">
      <WatchlistRail orgs={orgs} />
      <section className="detail" data-zone="detail">
        {m ? (
          <Suspense key={m} fallback={<DetailSkeleton />}>
            <MarketPage id={m} retryHref={`/watchlist?m=${encodeURIComponent(m)}`} />
          </Suspense>
        ) : <DetailEmpty />}
      </section>
    </div>
  );
}
