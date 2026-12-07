// app/(app)/page.tsx — Opportunities, the home page (D31). Guaranteed contradiction edges and statistical calibration
// signals in separate sections, then the full table; filters and the Details drawer live in the URL. Old market
// deep links (/?m=<slug>) redirect to the market page.
import { redirect } from 'next/navigation';
import { readOpportunities, readDrawer } from '@/lib/opportunities-read.mjs';
import { parseOppParams, buildOpportunities, oppHref } from '@/lib/opportunities-format.mjs';
import { fmtAge } from '@/lib/screener-format.mjs';
import { fmtUsd2 } from '@/lib/edge-format.mjs';
import { canonicalJson } from '@/core/edges/detect.js';
import { OppCard, OppChips, OppTable, OppDrawer, type Item } from '@/components/opportunities/Opportunities';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;

export default async function OpportunitiesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;
  const sp: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) sp[k] = Array.isArray(v) ? v[0] : v;
  // old deep links: watchlist rows used numeric market ids, search used event slugs
  if (sp.m) redirect(/^\d+$/.test(sp.m) ? `/watchlist?m=${sp.m}` : `/markets?m=${encodeURIComponent(sp.m)}`);
  const f = parseOppParams(sp);
  const nowMs = Date.now();

  let data: Awaited<ReturnType<typeof readOpportunities>> | null = null;
  let error: string | null = null;
  try {
    data = await readOpportunities(nowMs);
  } catch (e) {
    error = e instanceof Error ? e.message : 'unknown error';
  }
  if (error || !data) {
    return (
      <div className="page-inner">
        <h1 className="page-title">Opportunities</h1>
        <div className="opp-state" role="alert"><div className="tone-r">Opportunities unavailable</div><div className="muted">{error}</div></div>
      </div>
    );
  }

  const v = buildOpportunities({ ...data, filters: f, nowMs });
  // a failing drawer read shows an error panel; it never takes the whole page down
  let drawer: Awaited<ReturnType<typeof readDrawer>> = null;
  let drawerError: string | null = null;
  if (f.open) {
    try {
      drawer = await readDrawer(f.open);
      if (!drawer) drawerError = 'This opportunity is no longer on record.';
    } catch (e) {
      drawerError = e instanceof Error ? e.message : 'unknown error';
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rec: any = drawer ? ((drawer as any).edge ?? (drawer as any).signal) : null;
  const canonical = rec?.booksUsed ? canonicalJson(rec.booksUsed) : null;
  const showG = f.type !== 'statistical';
  const showS = f.type !== 'guaranteed';

  return (
    <div className={`opp-layout ${drawer || drawerError ? 'has-drawer' : ''}`}>
      <div className="page-inner opp-main">
        <div className="opp-head">
          <div>
            <h1 className="page-title" data-field="headline">
              {v.best ? <>Best: <span className="num tone-g">+{fmtUsd2(v.best.valueUsd)}</span> locked in</> : 'Nothing worth trading right now'}
            </h1>
            <div className="muted opp-head-sub">
              {v.counts.guaranteed} guaranteed · {v.counts.statistical} statistical · after fees, at today&apos;s asks
            </div>
          </div>
          <div className="opp-live" data-field="scan-status">
            <span className={`dot is-${v.scan.state}`} aria-hidden="true" />
            {v.scan.state === 'unknown'
              ? <>no open edges{v.scan.lastChangeSec != null ? ` · last change ${fmtAge(v.scan.lastChangeSec)} ago` : ''}</>
              : <>{v.scan.state} · scanned {fmtAge(v.scan.ageSec)} ago</>}
          </div>
        </div>
        {v.scan.banner && <div className="opp-banner" role="alert">{v.scan.banner}</div>}
        <OppChips sp={sp} />

        {showG && (
          <section className="opp-sec">
            <div className="opp-sec-head"><span>Guaranteed · locked in at entry</span><span className="muted">sizes don&apos;t add up across cards: edges share legs</span></div>
            {v.guaranteedCards.length ? (
              <div className="opp-grid">{v.guaranteedCards.map((it: Item) => <OppCard key={it.key} it={it} sp={sp} />)}</div>
            ) : <div className="opp-empty muted">No guaranteed edge passes these filters right now.</div>}
          </section>
        )}

        {showS && (
          <section className="opp-sec">
            <div className="opp-sec-head"><span className="tone-s">Statistical · not guaranteed</span><span className="muted">based on how similar markets resolved</span></div>
            <div className="opp-grid">
              {v.statisticalCards.map((it: Item) => <OppCard key={it.key} it={it} sp={sp} />)}
              {v.statisticalCards.length < 3 && (
                <div className="opp-card opp-placeholder" data-field="bins-note">
                  {data.bins
                    ? <>Calibration bins: {data.bins.live} live · {data.bins.collecting} collecting · {data.bins.unconfirmed} unconfirmed<br /><span className="muted">More signals appear as resolved history grows.</span></>
                    : <>Calibration history is still being built.<br /><span className="muted">Signals appear once enough markets have resolved.</span></>}
                </div>
              )}
            </div>
          </section>
        )}

        <section className="opp-sec">
          <div className="opp-sec-head">
            <span>All opportunities · {v.counts.shown}</span>
            <span className="muted">
              {v.counts.hiddenSmall > 0 && <>{v.counts.hiddenSmall} under ${f.minUsd} hidden · <a href={oppHref(sp, { small: '1', min: undefined })}>show</a></>}
              {v.counts.hiddenSmall > 0 && v.counts.hiddenUntradable > 0 && ' · '}
              {v.counts.hiddenUntradable > 0 && <>{v.counts.hiddenUntradable} untradable hidden · <a href={oppHref(sp, { all: '1' })}>show</a></>}
            </span>
          </div>
          {v.table.length ? <OppTable items={v.table} sp={sp} /> : <div className="opp-empty muted">Nothing passes these filters. Try &ldquo;Show under $1&rdquo;.</div>}
        </section>
      </div>
      {drawer && <OppDrawer d={drawer} it={v.openItem} sp={sp} canonical={canonical} />}
      {!drawer && drawerError && (
        <aside className="opp-drawer" role="alert" data-field="drawer-error">
          <div className="opp-drawer-head"><div className="tone-r">Details unavailable</div>
            <a href={oppHref(sp, { open: undefined })} className="opp-close" aria-label="Close details">✕</a></div>
          <div className="muted">{drawerError}</div>
        </aside>
      )}
    </div>
  );
}
