// app/(app)/markets/page.tsx — a market page (D31): today's verified detail (probed serve, ?m=<event slug>) beside
// "Opportunities in this market", so markets and opportunities link both ways. Without ?m= it is a landing page:
// search hint + the markets that have opportunities right now.
import Link from 'next/link';
import { Suspense } from 'react';
import { DetailData, DetailSkeleton } from '@/components/zones/MarketDetailView';
import { readOpportunities } from '@/lib/opportunities-read.mjs';
import { buildOpportunities, parseOppParams, forEvent } from '@/lib/opportunities-format.mjs';
import { fmtUsd2 } from '@/lib/edge-format.mjs';
import { polymarketUrl } from '@/lib/screener-format.mjs';
import { Badge, type Item } from '@/components/opportunities/Opportunities';

export const dynamic = 'force-dynamic';

async function opportunitiesView() {
  // tradable only, small ones included: on a market page every real opportunity is worth listing
  const data = await readOpportunities();
  return buildOpportunities({ ...data, filters: parseOppParams({ small: '1' }) });
}

async function MarketOpportunities({ slug }: { slug: string }) {
  let items: Item[] = [];
  let error: string | null = null;
  try {
    items = forEvent(await opportunitiesView(), slug);
  } catch (e) {
    error = e instanceof Error ? e.message : 'unknown error';
  }
  return (
    <aside className="mkt-side" data-field="market-opportunities">
      <div className="mkt-side-card">
        <div className="mkt-side-title">Opportunities in this market</div>
        {error ? <div className="tone-r">{error}</div>
          : items.length === 0 ? <div className="muted">None right now. Edges and calibration signals for this market appear here when they open.</div>
          : items.map((it) => (
            <Link key={it.key} href={`/?open=${encodeURIComponent(it.key)}&small=1`} className="mkt-opp">
              <Badge kind={it.kind} short />
              <span className="mkt-opp-trade">{it.trade}</span>
              <span className={`num ${it.kind === 'guaranteed' ? 'tone-g' : 'tone-s'}`}>+{fmtUsd2(it.valueUsd)}{it.kind === 'statistical' ? ' exp.' : ''}</span>
            </Link>
          ))}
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

  let withOpps: Array<{ slug: string; title: string; n: number }> = [];
  try {
    const seen = new Map<string, { slug: string; title: string; n: number }>();
    for (const it of (await opportunitiesView()).table as Item[]) {
      if (!it.eventSlug) continue;
      const cur = seen.get(it.eventSlug) ?? { slug: it.eventSlug, title: it.kind === 'statistical' ? (it.eventTitle ?? it.title) : it.title, n: 0 };
      cur.n += 1;
      seen.set(it.eventSlug, cur);
    }
    withOpps = [...seen.values()].sort((a, b) => b.n - a.n).slice(0, 30);
  } catch { /* the landing still works without the list */ }

  return (
    <div className="page-inner">
      <h1 className="page-title">Markets</h1>
      <p className="muted">Search any Polymarket market with the search box above (⌘K). Every market page shows verified prices, confidence, history and any opportunities in it.</p>
      <div className="opp-sec-head" style={{ marginTop: 'var(--sp-6)' }}><span>Markets with opportunities right now</span></div>
      {withOpps.length === 0 ? <div className="opp-empty muted">None right now.</div> : (
        <div className="mkt-list">
          {withOpps.map((x) => (
            <Link key={x.slug} href={`/markets?m=${encodeURIComponent(x.slug)}`} className="mkt-list-row">
              <span>{x.title}</span><span className="muted">{x.n} opportunit{x.n === 1 ? 'y' : 'ies'}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
