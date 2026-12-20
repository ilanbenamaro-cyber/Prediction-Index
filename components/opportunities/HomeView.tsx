// components/opportunities/HomeView.tsx — the Opportunities home page body (D31; layout PR 5.3, plan 10.6), split out
// of the page so a hermetic test can render it with fixtures (renderToStaticMarkup via scripts/dev/tsx-hooks.mjs). The
// page does the reads; this renders the view model from lib/opportunities-format.mjs and never computes money itself.
//   headline (best single tradable guaranteed edge above the hurdle) · live status · counts line · filters ·
//   GUARANTEED cards · STATISTICAL compact cards + exposure groups · ALL table · details drawer.
import { ErrorState } from '@/components/ui/ErrorState';
import { StateChip } from '@/components/ui/StateChip';
import { Drawer } from '@/components/ui/Drawer';
import { fmtUsd } from '@/lib/fmt.mjs';
import { oppHref, bestTail, countsLine, OPPS_CSV_HREF } from '@/lib/opportunities-format.mjs';
import { parseSort } from '@/lib/data-table.mjs';
import { recentAges } from '@/lib/live-status.mjs';
import { OppChips, AllTable, OppDrawer, HurdleNav, GuaranteedCard, StatCard, TABLE_COLUMNS, type Item, type SparkEvents } from './Opportunities';
import { ExposureGroups } from './ExposureGroup';
import { LiveStatus } from './LiveStatus';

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
  spark = {},
  base = '/',
  nowMs = Date.now(),
}: {
  data: any;
  v: any;
  f: any;
  sp: SP;
  drawer?: any;
  drawerMissing?: boolean;
  drawerErrorRef?: string | null;
  canonical?: string | null;
  /** logged net-per-share points per guaranteed card (edge id); absent → no sparkline */
  spark?: SparkEvents;
  /** the page's path: '/' in the app, the gallery's own path in the gallery */
  base?: string;
  nowMs?: number;
}) {
  const showG = f.type !== 'statistical';
  const showS = f.type !== 'guaranteed';
  const href = (patch: SP) => oppHref(sp, patch, base);
  const tail = bestTail(v.best);
  const sort = parseSort(sp.sort, TABLE_COLUMNS);
  const open = !!(drawer || drawerMissing || drawerErrorRef);
  return (
    <div className={`opp-layout${open ? ' has-drawer' : ''}`}>
      <div className="page-inner opp-main">
        <header className="opp-head">
          <h1 className="opp-headline" data-field="headline">
            {v.best ? (
              <>
                Best: <span className="num tone-g">{fmtUsd(v.best.valueUsd, { sign: true })}</span> locked in
                {tail && <span className="opp-headline-tail">{tail}</span>}
              </>
            ) : (
              v.emptyHeadline
            )}
          </h1>
          <div className="opp-counts" data-field="counts">
            <span>{countsLine(v.counts)}</span>
            <details className="opp-hurdle-pop">
              <summary>
                {`your hurdle ${v.hurdle.text} `}
                <span className="opp-change">change</span>
              </summary>
              <HurdleNav sp={sp} apr={v.hurdle.apr} base={base} />
            </details>
          </div>
          <LiveStatus
            state={v.scan.state}
            scannedAt={v.scan.newestComputedAt}
            ageSec={v.scan.ageSec}
            lastChangeSec={v.scan.lastChangeSec}
            renderedAtSec={Math.floor(nowMs / 1000)}
            ages={recentAges(
              v.table.map((it: Item) => it.firstSeenAt),
              nowMs,
            )}
          />
        </header>
        {v.scan.banner && (
          <div className="opp-banner" role="alert">
            <StateChip icon="stale">Stale</StateChip> {v.scan.banner}
          </div>
        )}
        <OppChips sp={sp} base={base} />

        {showG && (
          <section className="opp-sec is-g" aria-labelledby="sec-g">
            <div className="opp-sec-head">
              <h2 id="sec-g">Guaranteed · locked in at entry</h2>
              <span className="muted">sizes don&apos;t add up across cards: edges share legs</span>
            </div>
            {v.guaranteedCards.length ? (
              <div className="opp-grid">
                {v.guaranteedCards.map((it: Item) => (
                  <GuaranteedCard key={it.key} it={it} detailsHref={href({ open: it.key })} spark={spark[it.id]} />
                ))}
              </div>
            ) : (
              <div className="opp-empty muted">No guaranteed edge passes these filters right now.</div>
            )}
          </section>
        )}

        {showS && (
          <section className="opp-sec is-s" aria-labelledby="sec-s">
            <div className="opp-sec-head">
              <h2 id="sec-s">Statistical · not guaranteed</h2>
              <span className="muted">
                based on how similar markets resolved
                {v.exposureSummary && <span data-field="exposure-summary"> · {v.exposureSummary}</span>}
              </span>
            </div>
            <div className="opp-grid is-compact">
              {v.statisticalCards.map((it: Item) => (
                <StatCard key={it.key} it={it} detailsHref={href({ open: it.key })} />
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
            <ExposureGroups groups={v.statGroups} />
          </section>
        )}

        <section className="opp-sec" aria-labelledby="sec-all">
          <div className="opp-sec-head">
            <h2 id="sec-all">{`All opportunities · ${v.counts.shown}`}</h2>
            <span className="muted" data-field="hidden-counts">
              {[
                v.counts.hiddenSmall > 0 && (
                  <span key="small">
                    {`${v.counts.hiddenSmall} under $${f.minUsd} hidden · `}
                    <a href={href({ small: '1', min: undefined, rows: undefined })}>show</a>
                  </span>
                ),
                v.counts.hiddenUntradable > 0 && (
                  <span key="untr">
                    {`${v.counts.hiddenUntradable} untradable hidden · `}
                    <a href={href({ all: '1', rows: undefined })}>show</a>
                  </span>
                ),
                v.counts.hiddenDust > 0 && (
                  <span key="dust" data-field="dust-count">
                    {`${v.counts.hiddenDust} dust hidden (fees exceed the edge) · `}
                    <a href={href({ dust: '1', rows: undefined })}>show</a>
                  </span>
                ),
                f.showDust && v.counts.dust > 0 && (
                  <span key="dust-on" data-field="dust-count">
                    {`${v.counts.dust} dust shown · `}
                    <a href={href({ dust: undefined })}>hide</a>
                  </span>
                ),
              ]
                .filter(Boolean)
                .flatMap((el, i) => (i ? [' · ', el] : [el]))}
            </span>
            <a className="opp-csv" href={OPPS_CSV_HREF} data-field="opps-csv">
              Download CSV
            </a>
          </div>
          {v.table.length ? (
            <AllTable items={v.table} sp={sp} base={base} sort={sort} />
          ) : (
            <div className="opp-empty muted">Nothing passes these filters. Try &ldquo;Show under $1&rdquo;.</div>
          )}
        </section>
      </div>
      {drawer && <OppDrawer d={drawer} it={v.openItem} sp={sp} canonical={canonical} base={base} />}
      {!drawer && (drawerMissing || drawerErrorRef) && (
        <Drawer closeHref={href({ open: undefined })} openerKey={f.open} label="Details unavailable" field="drawer-error" alert>
          <div className="drawer-head" role="alert">
            <div className="drawer-title">Details unavailable</div>
            <a href={href({ open: undefined })} className="drawer-close" aria-label="Close details">
              <span aria-hidden="true">✕</span>
            </a>
          </div>
          {drawerErrorRef ? (
            <ErrorState title="Couldn’t load these details" errorRef={drawerErrorRef} retryHref={href({})} />
          ) : (
            <div className="muted">This opportunity is no longer on record.</div>
          )}
        </Drawer>
      )}
    </div>
  );
}
