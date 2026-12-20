// components/opportunities/HomeView.tsx — the Opportunities home page body (D31), split out of app/(app)/page.tsx so
// a hermetic test can render it with fixtures (renderToStaticMarkup via scripts/dev/tsx-hooks.mjs). The page does
// the reads; this renders the view model from lib/opportunities-format.mjs and never computes money itself.
import { ErrorState } from '@/components/ui/ErrorState';
import { StateChip } from '@/components/ui/StateChip';
import { fmtAge, fmtUsd } from '@/lib/fmt.mjs';
import { oppHref } from '@/lib/opportunities-format.mjs';
import { OppCard, OppChips, OppTable, OppDrawer, HurdleNav, StatGroups, type Item } from './Opportunities';

/* eslint-disable @typescript-eslint/no-explicit-any */
type SP = Record<string, string | undefined>;

export function HomeView({
  data,
  v,
  f,
  sp,
  drawer = null,
  drawerMissing = false,
  drawerErrorRef = null,
  canonical = null,
}: {
  data: any;
  v: any;
  f: any;
  sp: SP;
  drawer?: any;
  drawerMissing?: boolean;
  drawerErrorRef?: string | null;
  canonical?: string | null;
}) {
  const showG = f.type !== 'statistical';
  const showS = f.type !== 'guaranteed';
  return (
    <div className={`opp-layout ${drawer || drawerMissing || drawerErrorRef ? 'has-drawer' : ''}`}>
      <div className="page-inner opp-main">
        <div className="opp-head">
          <div>
            <h1 className="page-title" data-field="headline">
              {v.best ? (
                <>
                  Best: <span className="num tone-g">{fmtUsd(v.best.valueUsd, { sign: true })}</span> locked in
                </>
              ) : (
                v.emptyHeadline
              )}
            </h1>
            <div className="muted opp-head-sub">
              {v.counts.guaranteed} guaranteed · {v.counts.statistical} statistical · after fees, at today&apos;s asks
            </div>
          </div>
          <div className="opp-live" data-field="scan-status">
            <span className={`dot is-${v.scan.state}`} aria-hidden="true" />
            {v.scan.state === 'unknown' ? (
              <>no open edges{v.scan.lastChangeSec != null ? ` · last change ${fmtAge(v.scan.lastChangeSec)} ago` : ''}</>
            ) : (
              <>
                {v.scan.state} · scanned {fmtAge(v.scan.ageSec)} ago
              </>
            )}
          </div>
        </div>
        {v.scan.banner && (
          <div className="opp-banner" role="alert">
            <StateChip icon="stale">Stale</StateChip> {v.scan.banner}
          </div>
        )}
        <OppChips sp={sp} />
        <HurdleNav sp={sp} apr={v.hurdle.apr} />

        {showG && (
          <section className="opp-sec">
            <div className="opp-sec-head">
              <span>Guaranteed · locked in at entry</span>
              <span className="muted">sizes don&apos;t add up across cards: edges share legs</span>
            </div>
            {v.guaranteedCards.length ? (
              <div className="opp-grid">
                {v.guaranteedCards.map((it: Item) => (
                  <OppCard key={it.key} it={it} sp={sp} />
                ))}
              </div>
            ) : (
              <div className="opp-empty muted">No guaranteed edge passes these filters right now.</div>
            )}
          </section>
        )}

        {showS && (
          <section className="opp-sec">
            <div className="opp-sec-head">
              <span className="tone-s">Statistical · not guaranteed</span>
              <span className="muted">
                based on how similar markets resolved
                {v.exposureSummary && <span data-field="exposure-summary"> · {v.exposureSummary}</span>}
              </span>
            </div>
            <div className="opp-grid">
              {v.statisticalCards.map((it: Item) => (
                <OppCard key={it.key} it={it} sp={sp} />
              ))}
              {v.statisticalCards.length < 3 && (
                <div className="opp-card opp-placeholder" data-field="bins-note">
                  {data.bins ? (
                    <>
                      Calibration bins: {data.bins.live} live · {data.bins.collecting} collecting · {data.bins.unconfirmed} unconfirmed
                      <br />
                      <span className="muted">More signals appear as resolved history grows.</span>
                    </>
                  ) : (
                    <>
                      Calibration history is still being built.
                      <br />
                      <span className="muted">Signals appear once enough markets have resolved.</span>
                    </>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        <section className="opp-sec">
          <div className="opp-sec-head">
            <span>All opportunities · {v.counts.shown}</span>
            <span className="muted" data-field="hidden-counts">
              {[
                v.counts.hiddenSmall > 0 && (
                  <span key="small">
                    {v.counts.hiddenSmall} under ${f.minUsd} hidden · <a href={oppHref(sp, { small: '1', min: undefined })}>show</a>
                  </span>
                ),
                v.counts.hiddenUntradable > 0 && (
                  <span key="untr">
                    {v.counts.hiddenUntradable} untradable hidden · <a href={oppHref(sp, { all: '1' })}>show</a>
                  </span>
                ),
                v.counts.hiddenDust > 0 && (
                  <span key="dust" data-field="dust-count">
                    {v.counts.hiddenDust} dust hidden (fees exceed the edge) · <a href={oppHref(sp, { dust: '1' })}>show</a>
                  </span>
                ),
                f.showDust && v.counts.dust > 0 && (
                  <span key="dust-on" data-field="dust-count">
                    {v.counts.dust} dust shown · <a href={oppHref(sp, { dust: undefined })}>hide</a>
                  </span>
                ),
              ]
                .filter(Boolean)
                .flatMap((el, i) => (i ? [' · ', el] : [el]))}
            </span>
          </div>
          {v.table.length ? (
            <>
              <OppTable items={v.table.filter((it: Item) => it.kind === 'guaranteed')} sp={sp} />
              <StatGroups groups={v.statGroups} sp={sp} />
            </>
          ) : (
            <div className="opp-empty muted">Nothing passes these filters. Try &ldquo;Show under $1&rdquo;.</div>
          )}
        </section>
      </div>
      {drawer && <OppDrawer d={drawer} it={v.openItem} sp={sp} canonical={canonical} />}
      {!drawer && (drawerMissing || drawerErrorRef) && (
        <aside className="opp-drawer" role="alert" data-field="drawer-error">
          <div className="opp-drawer-head">
            <div className="tone-r">Details unavailable</div>
            <a href={oppHref(sp, { open: undefined })} className="opp-close" aria-label="Close details">
              <span aria-hidden="true">✕</span>
            </a>
          </div>
          {drawerErrorRef ? (
            <ErrorState title="Couldn’t load these details" errorRef={drawerErrorRef} retryHref={oppHref(sp, {})} />
          ) : (
            <div className="muted">This opportunity is no longer on record.</div>
          )}
        </aside>
      )}
    </div>
  );
}
