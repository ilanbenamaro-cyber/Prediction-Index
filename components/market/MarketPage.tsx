// components/market/MarketPage.tsx — the async data boundary of the one market view (PR 5.4): the authoritative serve
// (lib/detail-data.mjs, the same deps as /api/market) and this market's opportunities (the one cached list), read in
// parallel, then rendered by MarketView. Used by /markets?m= and /watchlist?m=. Wrap it in
// <Suspense key={id} fallback={<DetailSkeleton />}>.
import { DetailError, type DetailProps } from '@/components/zones/MarketDetailView';
import { MarketOpportunitiesCard } from '@/components/opportunities/MarketOpportunities';
import { AddToWatchlist } from '@/components/zones/AddToWatchlist';
import { loadDetailData } from '@/lib/detail-data.mjs';
import { DETAIL_DEPS } from '@/lib/detail-deps';
import { loadMarketOpps } from '@/lib/market-opps';
import { MarketView } from './MarketView';

/** The async boundary for one market (wrap it in <Suspense key={id} fallback={<DetailSkeleton />}>). */
export async function MarketPage({ id, retryHref }: { id: string; retryHref: string }) {
  const [d, opps] = await Promise.all([loadDetailData(id, DETAIL_DEPS), loadMarketOpps(id)]);
  if (d.ok === false) {
    return (
      <div className="mkt-layout" data-zone="market-view">
        <div className="mkt-main">
          {d.errorRef ? (
            <DetailError id={id} status={d.status} errorRef={d.errorRef} retryHref={retryHref} />
          ) : (
            <DetailError id={id} status={d.status} message={d.message} />
          )}
        </div>
        <MarketOpportunitiesCard slug={id} st={opps} retryHref={retryHref} />
      </div>
    );
  }
  // KEY the control on the server-side membership (useState in AddToWatchlist does not re-read `initial`).
  const addControl = d.watch ? <AddToWatchlist key={d.watch.key} slug={id} orgs={d.watch.orgs} initial={d.watch.membership} /> : null;
  const detail: DetailProps = {
    record: d.record,
    envelope: d.envelope,
    hist: d.hist,
    deltas: d.deltas,
    movers: d.movers,
    narrativeBits: d.narrativeBits,
    legMovement: d.legMovement,
    timingEdges: d.timingEdges,
    addControl,
  };
  return <MarketView slug={id} detail={detail} opps={opps} retryHref={retryHref} />;
}
