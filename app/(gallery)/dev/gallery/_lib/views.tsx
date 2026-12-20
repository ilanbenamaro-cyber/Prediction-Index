// app/(gallery)/dev/gallery/_lib/views.tsx — the UI gallery's views (PR 5.0). Each renders the REAL presentational
// components on fixture data from test/fixtures/gallery (no DB, no auth, no network). The page files only gate
// (requireGallery) and pick a view, so test/ui-gallery.test.js can render every view hermetically.
import Link from 'next/link';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FIXTURE_NOTE,
  homeFixture,
  volumeHomeFixture,
  galleryDrawer,
  gallerySpark,
  drawerFixture,
  signalDrawerFixture,
  edgePageFixture,
  calibrationFixture,
  trackRecordFixture,
  watchlistFixture,
  marketFixture,
  marketOppsFixture,
} from '@/test/fixtures/gallery/index.mjs';
import { canonicalJson } from '@/core/edges/detect.js';
import { landingState, sidebarState } from '@/lib/opportunities-view.mjs';
import { checkFloors, parseTokens, resolveTokens, chartPairs, CHART_MIN_DE } from '@/lib/design-tokens.mjs';
import { KindBadge } from '@/components/ui/KindBadge';
import { HomeView } from '@/components/opportunities/HomeView';
import { OppCard, OppChips, HurdleNav, type Item } from '@/components/opportunities/Opportunities';
import { ExposureGroups } from '@/components/opportunities/ExposureGroup';
import { LiveQuote } from '@/components/opportunities/LiveQuote';
import { MarketOpportunitiesCard, MarketsLanding } from '@/components/opportunities/MarketOpportunities';
import { EdgeDetail } from '@/components/screener/EdgeDetail';
import { TradeTicket } from '@/components/ui/TradeTicket';
import { LegList } from '@/components/ui/LegList';
import { MathLine } from '@/components/ui/MathLine';
import { legRows } from '@/lib/detail-view.mjs';
import { CalibrationPanel, type CalMarketData } from '@/components/screener/CalibrationPanel';
import { TrackRecordView } from '@/components/record/TrackRecordView';
import { DetailEmpty, DetailSkeleton } from '@/components/zones/MarketDetailView';
import { MarketView as SharedMarketView } from '@/components/market/MarketView';
import { AddToWatchlist } from '@/components/zones/AddToWatchlist';
import { RailFrame, RailSkeleton } from '@/components/zones/WatchlistRail';
import { WatchlistRows, type ScanRow } from '@/components/zones/WatchlistRows';
import { ErrorState } from '@/components/ui/ErrorState';
import { ShapeNotice } from '@/components/zones/ShapeNotice';
import { BoundOnlyList } from '@/components/zones/BoundOnlyList';
import { SettlementConsensus } from '@/components/zones/SettlementConsensus';
import HowItWorksPage from '@/app/(public)/how-it-works/page';
import { AppFrame } from '@/components/shell/AppFrame';
import { PublicShell } from '@/components/public/PublicShell';
import { WelcomeView, RecordHeadlineCard } from '@/components/public/Welcome';
import { TermsView } from '@/components/public/Terms';
import { welcomeModel, recordHeadline } from '@/lib/welcome-format.mjs';
import { publicTrackRecordPage, publicStatusParam } from '@/lib/record-format.mjs';
import WELCOME_SNAPSHOT from '@/lib/welcome-snapshot.json';
import AppNotFound from '@/app/(app)/not-found';
import { PageSkeleton } from '@/components/ui/PageSkeleton';
import { LOADING_VIEWS } from '@/lib/loading-views.mjs';
import { ErrorDemo } from './ErrorDemo';
import LoginPage from '@/app/(auth)/login/page';
import SignupPage from '@/app/(auth)/signup/page';
import { ROUTES, COMPONENTS, FEATURES, type Shape } from './registry';
import { AlertBell } from '@/components/ui/AlertBell';
import { GALLERY_UNREAD } from '@/test/fixtures/gallery/alerts.mjs';
import { AlertsNotSetUpView } from './alerts-view';
export { ChartsView } from './charts-view';

/* eslint-disable @typescript-eslint/no-explicit-any */
const GALLERY_EMAIL = 'gallery@example.test';
const href = (path: string) => (path ? `/dev/gallery/${path}` : '/dev/gallery');

/** The authenticated app frame of app/(app)/layout.tsx (components/shell/AppFrame.tsx), with a fixture email, a fixture
 *  bell count and the gallery's fixture search instead of the session user. */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <AppFrame userEmail={GALLERY_EMAIL} bell={<AlertBell count={GALLERY_UNREAD} />} searchEndpoint={`${href('')}/search`}>
      {children}
    </AppFrame>
  );
}

/** The gallery strip: what this is, and the route list. It renders AFTER the page (gallery layout), so on a shell page
 *  the app's own skip link is the first thing Tab reaches, as in the real app. */
export function GalleryBar() {
  return (
    <div className="gal-bar" data-zone="gallery-bar">
      <Link href="/dev/gallery" className="gal-brand">
        UI gallery
      </Link>
      <span className="gal-note">{FIXTURE_NOTE}</span>
      <nav className="gal-nav" aria-label="Gallery pages">
        {ROUTES.filter((r) => r.path).map((r) => (
          <Link key={r.path} href={href(r.path)}>
            {r.title}
          </Link>
        ))}
      </nav>
    </div>
  );
}

export function IndexView() {
  return (
    <div className="gal-page">
      <h1 className="page-title">UI gallery</h1>
      <p className="muted gal-lead">
        Every page view and component, rendered by the real components on fixture data from test/fixtures. Local only: the route exists when UI_GALLERY=on.
      </p>
      <h2 className="gal-h2">Page views</h2>
      <ul className="gal-routes" data-field="gallery-routes">
        {ROUTES.filter((r) => r.path).map((r) => (
          <li key={r.path}>
            <Link href={href(r.path)}>{r.title}</Link> <span className="muted">{r.about}</span>
          </li>
        ))}
      </ul>
      <h2 className="gal-h2">Phase 4 pieces</h2>
      <div className="gal-scroll" tabIndex={0} role="region" aria-label="Phase 4 pieces">
        <table className="gal-table" data-field="gallery-features">
          <caption className="muted">Where each UI piece from PRs 4.1–4.7 shows</caption>
          <thead>
            <tr>
              <th scope="col">Piece</th>
              <th scope="col">PR</th>
              <th scope="col">Shown in</th>
            </tr>
          </thead>
          <tbody>
            {FEATURES.map((f) => (
              <tr key={f.name}>
                <td>{f.name}</td>
                <td className="num">{f.pr}</td>
                <td>
                  {f.routes.length > 6 ? (
                    <span className="muted">{f.routes.length} pages</span>
                  ) : (
                    f.routes.map((r, i) => (
                      <span key={r}>
                        {i ? ', ' : ''}
                        <Link href={href(r)}>{r}</Link>
                      </span>
                    ))
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2 className="gal-h2">Component inventory</h2>
      <div className="gal-scroll" tabIndex={0} role="region" aria-label="Component inventory">
        <table className="gal-table" data-field="gallery-components">
          <caption className="muted">Where each file in components/ renders</caption>
          <thead>
            <tr>
              <th scope="col">Component</th>
              <th scope="col">Rendered in</th>
            </tr>
          </thead>
          <tbody>
            {COMPONENTS.map((c) => (
              <tr key={c.file}>
                <td className="num">{c.file.replace(/^components\//, '')}</td>
                <td>
                  {c.unchecked && !c.routes.length ? (
                    <span className="muted">{c.unchecked}</span>
                  ) : c.routes.length > 6 ? (
                    <span className="muted">
                      {c.routes.length} pages (every {c.routes[0].startsWith('market/') ? 'market' : 'shell'} page)
                    </span>
                  ) : (
                    c.routes.map((r, i) => (
                      <span key={r}>
                        {i ? ', ' : ''}
                        <Link href={href(r)}>{r}</Link>
                      </span>
                    ))
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const SWATCH_GROUPS: [string, string[]][] = [
  ['Surfaces', ['--bg', '--bg-sunk', '--surface-1', '--surface-2', '--surface-3']],
  ['Borders', ['--border', '--border-strong', '--border-input']],
  ['Text', ['--text', '--text-2', '--text-3']],
  ['Kind and state', ['--g', '--g-ink', '--g-wash', '--s', '--s-ink', '--s-wash', '--neg', '--neg-wash', '--info', '--focus']],
  ['Charts', ['--ch-1', '--ch-2', '--ch-3', '--ch-ref', '--ch-band']],
];

/** Reads app/globals.css at render (the gallery runs only locally, from the repo). */
function globalsCss(): string {
  return readFileSync(join(process.cwd(), 'app', 'globals.css'), 'utf8');
}

export function TokensView() {
  const css = globalsCss();
  const resolved = resolveTokens(css);
  const sizes = parseTokens(css).filter((t) => /^--fs-\d+$|^--fs-body$/.test(t.name));
  const floors = checkFloors(css);
  const pairs = chartPairs(css);
  return (
    <div className="gal-page">
      <h1 className="page-title">Tokens</h1>
      <p className="muted gal-lead">
        Values read from the token block in app/globals.css; ratios computed by lib/design-tokens.mjs (the same code test/design-tokens.test.js runs).
      </p>
      {SWATCH_GROUPS.map(([title, names]) => (
        <section key={title}>
          <h2 className="gal-h2">{title}</h2>
          <div className="gal-swatches">
            {names.map((n) => (
              <div key={n} className="gal-swatch">
                <span className="gal-chip" style={{ background: `var(${n})` }} aria-hidden="true" />
                <span className="num">{n}</span>
                <span className="num muted">{resolved.get(n)}</span>
              </div>
            ))}
          </div>
        </section>
      ))}
      <h2 className="gal-h2">Type scale</h2>
      <div className="gal-type">
        {sizes.map((t) => (
          <div key={t.name} className="gal-type-row">
            <span className="num muted gal-type-name">
              {t.name} · {t.value}
            </span>
            <span style={{ fontSize: `var(${t.name})` }}>Best edge locked in</span>
            <span className="num" style={{ fontSize: `var(${t.name})` }}>
              +$3.23 · 6.1%/yr
            </span>
          </div>
        ))}
      </div>
      <h2 className="gal-h2">Chart series separation</h2>
      <div className="gal-scroll" tabIndex={0} role="region" aria-label="Chart colour distances">
        <table className="gal-table" data-field="gallery-chart-pairs">
          <caption className="muted">OKLab ΔE×100 between series, normal vision and simulated colour blindness (floor {CHART_MIN_DE})</caption>
          <thead>
            <tr>
              <th scope="col">Pair</th>
              <th scope="col" className="r">
                Normal
              </th>
              <th scope="col" className="r">
                Protan
              </th>
              <th scope="col" className="r">
                Deutan
              </th>
              <th scope="col" className="r">
                Tritan
              </th>
            </tr>
          </thead>
          <tbody>
            {pairs.map((p) => (
              <tr key={`${p.a}|${p.b}`}>
                <td className="num">
                  {p.a} · {p.b}
                </td>
                <td className="num r">{p.normal.toFixed(1)}</td>
                <td className="num r">{p.protan.toFixed(1)}</td>
                <td className="num r">{p.deutan.toFixed(1)}</td>
                <td className="num r">{p.tritan.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2 className="gal-h2">Contrast floors</h2>
      <div className="gal-scroll" tabIndex={0} role="region" aria-label="Contrast floors">
        <table className="gal-table" data-field="gallery-contrast">
          <caption className="muted">Each text and control colour pair against its WCAG floor</caption>
          <thead>
            <tr>
              <th scope="col">Foreground</th>
              <th scope="col">Background</th>
              <th scope="col" className="r">
                Ratio
              </th>
              <th scope="col" className="r">
                Floor
              </th>
              <th scope="col">Why</th>
            </tr>
          </thead>
          <tbody>
            {floors.map((f) => (
              <tr key={`${f.fg}|${f.bg}`}>
                <td className="num">{f.fg}</td>
                <td className="num">{f.bg}</td>
                <td className="num r">{f.ratio == null ? '—' : `${f.ratio.toFixed(2)}:1`}</td>
                <td className="num r">
                  {f.ok ? '' : 'FAIL '}
                  {f.min}:1
                </td>
                <td className="muted">{f.why}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ComponentsView() {
  const now = Date.now();
  const { v, sp } = homeFixture(now, {});
  const g: Item = v.guaranteedCards[0];
  const s: Item = v.statisticalCards[0];
  const survival = marketFixture('survival')!.record as any;
  const edgeRec = (drawerFixture(now).drawer as any).edge;
  const signalRec = (signalDrawerFixture(now).drawer as any).signal;
  return (
    <div className="page-inner gal-components">
      <h1 className="page-title">Components</h1>

      <h2 className="gal-h2">Kind badges</h2>
      <div className="gal-row">
        <KindBadge kind="guaranteed" />
        <KindBadge kind="statistical" />
        <KindBadge kind="guaranteed" short />
        <KindBadge kind="statistical" short />
      </div>

      <h2 className="gal-h2">Filters and hurdle</h2>
      <OppChips sp={sp} base="/dev/gallery/components" />
      <HurdleNav sp={sp} apr={v.hurdle?.apr ?? 0.04} base="/dev/gallery/components" />

      <h2 className="gal-h2">Opportunity cards</h2>
      <div className="opp-grid">
        <OppCard it={g} sp={sp} base="/dev/gallery/opportunities" spark={gallerySpark(now, [g])[g.id]} />
        <OppCard it={s} sp={sp} base="/dev/gallery/opportunities" />
      </div>

      <h2 className="gal-h2">Exposure group</h2>
      <ExposureGroups groups={v.statGroups} />

      <h2 className="gal-h2">Trade links</h2>
      <div className="gal-row">
        <LiveQuote
          href="https://polymarket.com/event/gallery"
          kind="guaranteed"
          tradable
          stale={false}
          computedAt={new Date(now - 20_000).toISOString()}
          field="trade"
        />
        <LiveQuote
          href="https://polymarket.com/event/gallery"
          kind="statistical"
          tradable
          stale={false}
          computedAt={new Date(now - 20_000).toISOString()}
          field="trade"
        />
        <LiveQuote href="https://polymarket.com/event/gallery" kind="guaranteed" tradable={false} stale computedAt={null} field="trade" />
      </div>

      <h2 className="gal-h2">Trade ticket, legs and maths</h2>
      <div className="gal-stack gal-data">
        <TradeTicket item={edgeRec} title="Orders: guaranteed edge" />
        <TradeTicket item={signalRec} title="Orders: statistical signal" />
        <LegList legs={legRows(edgeRec)} />
        <MathLine edge={edgeRec} />
      </div>

      <h2 className="gal-h2">Add to watchlist</h2>
      <div className="gal-stack">
        <AddToWatchlist slug="gallery-a" orgs={[]} initial={{ personal: false, orgIds: [] }} />
        <AddToWatchlist slug="gallery-b" orgs={[{ id: 'o1', name: 'Desk' }]} initial={{ personal: true, orgIds: [] }} />
        <AddToWatchlist
          slug="gallery-c"
          orgs={[
            { id: 'o1', name: 'Desk' },
            { id: 'o2', name: 'Research' },
          ]}
          initial={{ personal: false, orgIds: ['o2'] }}
        />
      </div>

      <h2 className="gal-h2">States</h2>
      <ErrorState title="Opportunities unavailable" errorRef="a1b2c3d4" retryHref="/dev/gallery/components" />
      <div className="gal-frame">
        <DetailEmpty />
      </div>
      <div className="gal-frame">
        <DetailSkeleton />
      </div>
      <div className="gal-frame gal-rail">
        <RailFrame>
          <RailSkeleton />
        </RailFrame>
      </div>

      <h2 className="gal-h2">Notices and bounds</h2>
      <ShapeNotice label="Fixture">A shape notice: why this board is not what the standard model assumes.</ShapeNotice>
      <BoundOnlyList
        rungs={[
          { threshold: 110000, label: '$110k', bound: 'upper', value: 0.42 },
          { threshold: 120000, label: '$120k', bound: 'lower', value: 0.08 },
        ]}
      />

      <h2 className="gal-h2">Settlement consensus</h2>
      <SettlementConsensus markets={survival.snapshot.derived.markets} impliedMedian={survival.snapshot.derived.implied_median ?? null} unit="$" />

      <h2 className="gal-h2">Alerts bell and the not-set-up page</h2>
      <div className="gal-row">
        <AlertBell count={null} />
        <AlertBell count={0} />
        <AlertBell count={7} />
        <AlertBell count={140} />
      </div>
      <AlertsNotSetUpView />

      <p className="muted gal-lead">Keyboard shortcuts: press ? on any shell page for the legend.</p>
    </div>
  );
}

/** The home page in four states: default; everything shown (dust, small, untradable, hurdle 0); a guaranteed edge's
 *  drawer; a statistical signal's drawer. `sp` is the URL state the real page would parse. */
type GallerySP = Record<string, string | undefined>;
const OPP_BASE: Record<string, string> = { '': '/dev/gallery/opportunities', volume: '/dev/gallery/opportunities/volume' };

/**
 * The Opportunities home on fixtures. The main and prod-volume pages read their own search params (filters, sort,
 * "Show all", ?open= for the drawer) with links that stay on the same gallery page, so the drawer can be opened and
 * closed from the list and focus returns to its opener. The drawer / signal / all pages are fixed snapshots.
 */
export function OpportunitiesView({ variant = '', sp: raw = {} }: { variant?: '' | 'all' | 'drawer' | 'signal' | 'volume'; sp?: GallerySP }) {
  const now = Date.now();
  if (variant === 'drawer' || variant === 'signal') {
    const { key, drawer } = variant === 'drawer' ? drawerFixture(now) : signalDrawerFixture(now);
    const { data, v, f, sp } = homeFixture(now, { open: key });
    const rec = (drawer as any).edge ?? (drawer as any).signal;
    return (
      <HomeView data={data} v={v} f={f} sp={sp} drawer={drawer} canonical={canonicalJson(rec.booksUsed)} spark={gallerySpark(now, v.guaranteedCards)} base={OPP_BASE['']} nowMs={now} />
    );
  }
  if (variant === 'all') {
    const { data, v, f, sp } = homeFixture(now, { dust: '1', all: '1', small: '1' });
    return <HomeView data={data} v={v} f={f} sp={sp} spark={gallerySpark(now, v.guaranteedCards)} base={OPP_BASE['']} nowMs={now} />;
  }
  const { data, v, f, sp } = variant === 'volume' ? volumeHomeFixture(now, raw) : homeFixture(now, raw);
  const drawer = f.open ? galleryDrawer(now, f.open) : null;
  const rec = drawer ? ((drawer as any).edge ?? (drawer as any).signal) : null;
  return (
    <HomeView
      data={data}
      v={v}
      f={f}
      sp={sp}
      drawer={drawer}
      drawerMissing={!!f.open && !drawer}
      canonical={rec?.booksUsed ? canonicalJson(rec.booksUsed) : null}
      spark={gallerySpark(now, v.guaranteedCards)}
      base={OPP_BASE[variant] ?? OPP_BASE['']}
      nowMs={now}
    />
  );
}

function okView(now: number) {
  const { data, v } = homeFixture(now, {});
  return { ok: true as const, data, view: v };
}

export function MarketsLandingView() {
  return <MarketsLanding st={landingState(okView(Date.now()))} />;
}

/** One market page: the ONE market view both routes render (components/market/MarketView.tsx, PR 5.4), from fixtures. */
export function MarketView({ shape }: { shape: Shape }) {
  const m = marketFixture(shape);
  if (!m) return null;
  const slug = `gallery-${shape}`;
  const addControl = <AddToWatchlist slug={slug} orgs={[{ id: 'gal-org', name: 'Desk' }, { id: 'gal-org-2', name: 'Research' }]} initial={{ personal: false, orgIds: [] }} />;
  return <SharedMarketView slug={slug} detail={{ ...(m as any), addControl }} opps={marketOppsFixture(shape) as any} />;
}

/** /watchlist?m=: the rail beside the same market view. */
export function WatchlistView() {
  const rows = watchlistFixture(Date.now()) as ScanRow[];
  const m = marketFixture('categorical')!;
  return (
    <div className="wl-split">
      <RailFrame>
        <WatchlistRows rows={rows} />
      </RailFrame>
      <section className="detail" data-zone="detail">
        <SharedMarketView slug="gallery-categorical" detail={m as any} opps={marketOppsFixture('categorical') as any} retryHref="/watchlist?m=gallery-categorical" />
      </section>
    </div>
  );
}

/** FE P2-5: the rail in an org view (two orgs, so the scope select shows), with the pending banner and an admin's
 *  panel (join code, two pending members) from fixtures, so the accessibility walk covers the org controls. */
export function WatchlistOrgView() {
  const desk = '00000000-0000-4000-8000-00000000d001';
  const research = '00000000-0000-4000-8000-00000000d002';
  const rows = (watchlistFixture(Date.now()) as ScanRow[]).map((r, i) =>
    i < 2 ? { ...r, scopes: ['personal', 'org'] as ScanRow['scopes'], org_id: desk, org_ids: [desk] } : r,
  );
  const membership = {
    pending: true,
    fallback: { kind: 'not-admin' as const },
    panels: {
      [desk]: {
        kind: 'ready' as const,
        joinCode: { code: 'K7QM4XNP2RTA', expiresAt: '2027-01-15T00:00:00Z' },
        pending: [
          { user_id: '00000000-0000-4000-8000-0000000000a1', created_at: '2026-12-17T09:30:00Z', display_name: 'Sam Ortega', email: 'sam@example.test' },
          { user_id: '00000000-0000-4000-8000-0000000000a2', created_at: '2026-12-18T16:05:00Z', display_name: null, email: null },
        ],
      },
    },
  };
  const m = marketFixture('categorical')!;
  return (
    <div className="wl-split">
      <RailFrame>
        <WatchlistRows rows={rows} orgs={[{ id: desk, name: 'Desk' }, { id: research, name: 'Research' }]} membership={membership} initialOrgId={desk} />
      </RailFrame>
      <section className="detail" data-zone="detail">
        <SharedMarketView slug="gallery-categorical" detail={m as any} opps={marketOppsFixture('categorical') as any} retryHref="/watchlist?m=gallery-categorical" />
      </section>
    </div>
  );
}

export function EdgeView() {
  const p = edgePageFixture(Date.now());
  return <EdgeDetail {...(p as any)} canonical={canonicalJson(p.edge.booksUsed)} />;
}

export function CalibrationView() {
  const now = Date.now();
  const d = calibrationFixture(now);
  return <CalibrationPanel d={d as CalMarketData} nowMs={now} canonical={canonicalJson(d.current[0].booksUsed)} />;
}

/** The track record from the seeded fixture; the row filters and pager link back to the gallery route. */
export function TrackRecordGalleryView({ kind, status, p }: { kind?: string; status?: string; p?: string } = {}) {
  return <TrackRecordView v={trackRecordFixture(Date.now(), { kind, status }, Number(p) || 1) as any} base="/dev/gallery/track-record" />;
}

/** The method page in the public shell, as app/(public)/how-it-works renders it (static, PR 6.1). */
export function HowItWorksView() {
  return (
    <PublicShell>
      <HowItWorksPage />
    </PublicShell>
  );
}

/** /welcome from the committed snapshot, with the record headline as it looks when flags.publicTrackRecord is on
 *  (fixture record world); the real page shows the headline only with the flag on. */
export function WelcomeGalleryView() {
  return (
    <PublicShell>
      <WelcomeView m={welcomeModel(WELCOME_SNAPSHOT)} record={<RecordHeadlineCard lines={recordHeadline(trackRecordFixture(Date.now()) as any)} />} />
    </PublicShell>
  );
}

/** /terms (draft pending legal review) in the public shell. */
export function TermsGalleryView() {
  return (
    <PublicShell>
      <TermsView />
    </PublicShell>
  );
}

/** The signed-out /track-record (flags.publicTrackRecord on): settled rows and aggregates only, in the public shell. */
export function PublicTrackRecordGalleryView({ kind, status, p }: { kind?: string; status?: string; p?: string } = {}) {
  const v = publicTrackRecordPage(trackRecordFixture(Date.now(), { kind, status: publicStatusParam(status) }, Number(p) || 1) as any);
  return (
    <PublicShell recordLink current="/track-record">
      <TrackRecordView v={v} base="/dev/gallery/track-record/public" />
    </PublicShell>
  );
}
/** The real app/(app)/not-found.tsx, as /nope renders it for a signed-in user. */
export const NotFoundView = AppNotFound;

/** Every loading.tsx skeleton under app/(app), from the same table the routes read (headings one level down here). */
export function LoadingView() {
  return (
    <div className="page-inner" data-field="gallery-loading">
      <h1 className="page-title">Loading states</h1>
      <p className="muted">What each route streams while the server reads. On the route itself the title is the page&apos;s h1.</p>
      {Object.entries(LOADING_VIEWS).map(([key, v]) => (
        <section key={key} className="gal-loading" aria-label={`${v.file}`}>
          <p className="gal-note">{v.file}</p>
          <PageSkeleton title={v.title} label={v.label} layout={v.layout} level={2} />
        </section>
      ))}
    </div>
  );
}

/** The real app/(app)/error.tsx boundary: a server error (digest shown as the reference) and a client-side throw. */
export function ErrorBoundaryView() {
  return (
    <div data-field="gallery-error">
      <div className="page-inner">
        <h1 className="page-title">Error boundary</h1>
        <p className="muted">app/(app)/error.tsx with a server error (its digest is the reference), then a client-side error (no digest, no reference).</p>
      </div>
      <ErrorDemo digest="2154038578" />
      <ErrorDemo />
    </div>
  );
}
export const LoginView = LoginPage;
export const SignupView = SignupPage;
