// app/(gallery)/dev/gallery/_lib/registry.ts — what the UI gallery shows (PR 5.0): its routes, and where every component
// file in components/ renders. test/ui-gallery.test.js holds this to the tree: every component file has an entry, every
// entry's routes exist, and each `marker` (a substring of the component's own markup) appears in the hermetic render
// of each route it names. A component with no server markup to check says why in `unchecked`.

export const SHAPES = ['binary', 'survival', 'bucket', 'bucket-guarded', 'touch', 'categorical', 'deadline-cdf'] as const;
export type Shape = (typeof SHAPES)[number];

export interface GalleryRoute {
  path: string;
  title: string;
  about: string;
  shell: boolean;
}

const SHAPE_ABOUT: Record<Shape, string> = {
  binary: 'Yes/No market',
  survival: 'threshold ladder (survival curve)',
  bucket: 'bucket ladder (distribution)',
  'bucket-guarded': 'bucket ladder whose mass is out of band (raw prices only)',
  touch: 'directional touch (hit high / hit low)',
  categorical: 'categorical outcomes',
  'deadline-cdf': 'deadline ladder (timing curve)',
};

export const ROUTES: GalleryRoute[] = [
  { path: '', title: 'Index', about: 'This list and the component inventory.', shell: false },
  { path: 'tokens', title: 'Tokens', about: 'Colour, type, space, radius and motion tokens with computed contrast.', shell: false },
  { path: 'components', title: 'Components', about: 'Page-level controls and states on their own.', shell: true },
  {
    path: 'primitives',
    title: 'Shell and primitives',
    about: 'components/ui (PR 5.1): shell, badges, state chips, meters, buttons, links, chips, tabs, states.',
    shell: true,
  },
  { path: 'charts', title: 'Charts', about: 'The chart kit: every chart on fixtures, with its collecting state.', shell: true },
  { path: 'opportunities', title: 'Opportunities', about: 'The home page: headline, guaranteed and statistical sections, table.', shell: true },
  { path: 'opportunities/all', title: 'Opportunities · all', about: 'The home page with dust, small and untradable rows shown.', shell: true },
  { path: 'opportunities/drawer', title: 'Opportunities · drawer', about: 'The home page with a guaranteed edge open in the Details drawer.', shell: true },
  { path: 'opportunities/signal', title: 'Opportunities · signal', about: 'The home page with a statistical signal open in the Details drawer.', shell: true },
  {
    path: 'opportunities/volume',
    title: 'Opportunities · prod volume',
    about: 'The home page at prod volume: 20 edges and 130 signals (HTML weight and phone height).',
    shell: true,
  },
  { path: 'markets', title: 'Markets landing', about: 'Markets with opportunities right now.', shell: true },
  ...SHAPES.map((s) => ({ path: `market/${s}`, title: `Market · ${s}`, about: `Market page: ${SHAPE_ABOUT[s]}.`, shell: true })),
  { path: 'watchlist', title: 'Watchlist', about: 'The rail (one row per kind and lifecycle) beside a market.', shell: true },
  {
    path: 'watchlist/org',
    title: 'Watchlist · org',
    about: 'The rail in an org view: the scope select, the pending-approval banner and the admin panel (join code, pending members).',
    shell: true,
  },
  { path: 'edge', title: 'Edge page', about: 'One guaranteed edge: hero, legs, maths, depth per leg, spell timeline, and the action card.', shell: true },
  {
    path: 'calibration',
    title: 'Calibration page',
    about: 'One market against its bins: the reliability diagram, both sides, and the action card.',
    shell: true,
  },
  { path: 'track-record', title: 'Track record', about: 'Scored signals from the seeded record world.', shell: true },
  { path: 'alerts', title: 'Alerts', about: 'The inbox (unread and read alerts of every rule type) beside the rule editor.', shell: true },
  {
    path: 'alerts/delivery',
    title: 'Alerts · delivery',
    about: 'The rule editor with email and Telegram keys present, and a refused-change notice.',
    shell: true,
  },
  { path: 'alerts/empty', title: 'Alerts · first visit', about: 'No rules and no alerts yet: the empty inbox and the add-a-rule forms.', shell: true },
  {
    path: 'how-it-works',
    title: 'How it works',
    about: 'The method page: five steps, one diagram each (public and static, in the public shell).',
    shell: false,
  },
  {
    path: 'welcome',
    title: 'Welcome (public)',
    about:
      'The public landing page: the promise, a real scored edge as a receipt with its hash, its open spells, a timing curve snapshot, the record headline (flag on), access.',
    shell: false,
  },
  { path: 'terms', title: 'Terms (public)', about: 'Plain-language terms and disclaimers, marked as a draft pending legal review.', shell: false },
  {
    path: 'track-record/public',
    title: 'Track record · public',
    about: 'The signed-out record (flag on): settled rows and aggregates, no open signals, no hypothetical rows, no links into gated pages.',
    shell: false,
  },
  { path: 'not-found', title: 'Not found', about: 'The 404 inside the shell, as /nope renders it signed in.', shell: true },
  { path: 'loading', title: 'Loading states', about: 'Every route’s loading skeleton (app/(app)/**/loading.tsx).', shell: true },
  { path: 'error', title: 'Error boundary', about: 'The route error boundary: a server error with its reference, and a client-side error.', shell: true },
  { path: 'login', title: 'Login', about: 'The sign-in form (never submitted from here).', shell: false },
  { path: 'signup', title: 'Sign-up', about: 'The invite-acceptance form (never submitted from here).', shell: false },
  { path: 'reset-password', title: 'Reset password', about: 'Step 1 of the password reset: the email form (never submitted from here).', shell: false },
  {
    path: 'reset-password/update',
    title: 'Reset password · new password',
    about: 'Steps 2–3: the new-password form as a recovery session sees it (never submitted from here).',
    shell: false,
  },
];

const ALERTS = ['alerts', 'alerts/delivery', 'alerts/empty'];
const HOME = ['opportunities', 'opportunities/all', 'opportunities/drawer', 'opportunities/signal', 'opportunities/volume'];
const SHELL = ROUTES.filter((r) => r.shell).map((r) => r.path);
const MARKETS = SHAPES.map((s) => `market/${s}`);

export interface ComponentEntry {
  file: string;
  routes: string[];
  marker?: string;
  unchecked?: string;
}

const MARKETS_NO_GUARD = MARKETS.filter((r) => r !== 'market/bucket-guarded');
const DETAIL = [...MARKETS, 'watchlist'];
/** Pages where a kit chart draws from the market fixtures (every detail page has a price history with points). */
const CHARTS_LIVE = ['market/survival', 'market/bucket', 'market/touch', 'market/categorical', 'watchlist'];

const PUBLIC = ['how-it-works', 'welcome', 'terms', 'track-record/public'];

export const COMPONENTS: ComponentEntry[] = [
  // PR 6.1 public surface: the app frame (every shell page), the public shell, the disclaimer footer on both
  { file: 'components/shell/AppFrame.tsx', routes: SHELL, marker: '<div class="app">' },
  { file: 'components/public/PublicShell.tsx', routes: PUBLIC, marker: 'data-field="public-bar"' },
  { file: 'components/public/SiteFooter.tsx', routes: [...SHELL, ...PUBLIC], marker: 'data-field="site-footer"' },
  { file: 'components/public/Welcome.tsx', routes: ['welcome'], marker: 'data-field="welcome-example"' },
  { file: 'components/public/Terms.tsx', routes: ['terms'], marker: 'data-field="terms-draft"' },
  {
    file: 'components/public/RecordHeadline.tsx',
    routes: [],
    unchecked:
      'The async, flag-gated half of the record headline: it reads the cached track record, so the fixture-only gallery renders RecordHeadlineCard (Welcome.tsx) from the fixture record world on the welcome page instead.',
  },
  // PR 5.1 shell (every shell page) and primitives (the primitives page, plus where the app already uses them)
  { file: 'components/ui/SkipLink.tsx', routes: SHELL, marker: 'data-field="skip-link"' },
  { file: 'components/ui/TopBar.tsx', routes: SHELL, marker: 'data-field="topbar"' },
  { file: 'components/ui/NavLinks.tsx', routes: SHELL, marker: 'data-field="nav-top"' },
  { file: 'components/ui/BottomBar.tsx', routes: SHELL, marker: 'data-field="nav-bottom"' },
  { file: 'components/ui/UserMenu.tsx', routes: SHELL, marker: 'data-field="user-menu"' },
  // plan 6.2 alerts: the bell on every shell page (fixture count), the page on the alerts routes
  { file: 'components/ui/AlertBell.tsx', routes: SHELL, marker: 'data-field="alert-bell-count"' },
  { file: 'components/alerts/AlertsView.tsx', routes: [...ALERTS, 'components'], marker: 'data-zone="alerts"' },
  { file: 'components/alerts/AlertsInbox.tsx', routes: ALERTS, marker: 'data-field="alerts-inbox"' },
  { file: 'components/alerts/AlertRules.tsx', routes: ALERTS, marker: 'data-field="rule-add"' },
  {
    file: 'components/alerts/AlertBellLive.tsx',
    routes: [],
    unchecked:
      "The async server half of the bell: it reads the signed-in user's unread count from Supabase, so the fixture-only gallery renders AlertBell with a fixture count instead.",
  },
  { file: 'components/ui/PageHeader.tsx', routes: ['primitives'], marker: 'data-field="page-header"' },
  { file: 'components/ui/Card.tsx', routes: ['primitives'], marker: 'class="card card-g"' },
  { file: 'components/ui/StatTile.tsx', routes: ['primitives'], marker: 'data-field="stat-tile"' },
  { file: 'components/ui/KindBadge.tsx', routes: ['primitives', 'components', ...HOME, 'edge', 'calibration'], marker: 'data-field="kind-badge"' },
  { file: 'components/ui/StateChip.tsx', routes: ['primitives', 'market/binary', 'opportunities', 'edge'], marker: 'class="state-chip"' },
  { file: 'components/ui/ConfidenceMeter.tsx', routes: ['primitives', ...DETAIL], marker: 'class="conf-meter' },
  { file: 'components/ui/Button.tsx', routes: ['primitives'], marker: 'class="btn btn-danger"' },
  { file: 'components/ui/LinkOut.tsx', routes: ['primitives', 'edge', 'calibration', ...MARKETS], marker: 'class="link-out' },
  { file: 'components/ui/FilterChips.tsx', routes: ['primitives', ...HOME], marker: 'class="filter-chips"' },
  { file: 'components/ui/Tabs.tsx', routes: ['primitives'], marker: 'class="tabs"' },
  { file: 'components/ui/Tooltip.tsx', routes: ['primitives'], marker: 'role="tooltip"' },
  { file: 'components/ui/Skeleton.tsx', routes: ['primitives'], marker: 'class="skeleton"' },
  { file: 'components/ui/EmptyState.tsx', routes: ['primitives'], marker: 'data-field="empty-state"' },
  { file: 'components/ui/AsOf.tsx', routes: ['primitives'], marker: 'data-field="as-of"' },
  { file: 'components/ui/Num.tsx', routes: ['primitives'], marker: '<span class="num">$1,234.50</span>' },
  { file: 'components/ui/SrOnly.tsx', routes: ['primitives', ...HOME], marker: 'class="sr-only"' },
  { file: 'components/ui/DataTable.tsx', routes: ['primitives', ...HOME], marker: 'class="dt-wrap"' },
  { file: 'components/ui/Drawer.tsx', routes: ['primitives', 'opportunities/drawer', 'opportunities/signal'], marker: 'role="dialog"' },
  { file: 'components/zones/MarketSearch.tsx', routes: SHELL, marker: 'cmdbar-search' },
  {
    file: 'components/zones/KeyboardShortcuts.tsx',
    routes: SHELL,
    marker: 'data-field="kbd-legend"',
  },
  { file: 'components/ui/ErrorState.tsx', routes: ['components', 'primitives', 'error'], marker: 'data-field="error-state"' },
  // PR 5.8 page states and the method page's diagrams
  { file: 'components/ui/NotFoundState.tsx', routes: ['primitives', 'not-found'], marker: 'data-field="not-found"' },
  { file: 'components/ui/PageSkeleton.tsx', routes: ['primitives', 'loading'], marker: 'data-field="page-skeleton"' },
  { file: 'components/ui/SegmentError.tsx', routes: ['primitives', 'error'], marker: 'data-field="segment-error"' },
  { file: 'components/how/HowDiagrams.tsx', routes: ['how-it-works'], marker: 'data-field="how-fig-verify"' },
  { file: 'components/opportunities/HomeView.tsx', routes: HOME, marker: 'data-field="headline"' },
  { file: 'components/opportunities/Opportunities.tsx', routes: ['components', ...HOME], marker: 'data-field="opp-card"' },
  { file: 'components/opportunities/LiveQuote.tsx', routes: ['components', ...HOME], marker: 'data-field="trade"' },
  { file: 'components/opportunities/OppCardBody.tsx', routes: ['components', ...HOME], marker: 'class="opp-card-hero"' },
  { file: 'components/opportunities/AllRows.tsx', routes: HOME, marker: 'class="opp-row-title"' },
  { file: 'components/opportunities/LiveStatus.tsx', routes: HOME, marker: 'data-field="scan-status"' },
  { file: 'components/opportunities/ExposureGroup.tsx', routes: ['components', ...HOME], marker: 'class="opp-group"' },
  { file: 'components/opportunities/MarketOpportunities.tsx', routes: MARKETS, marker: 'data-field="market-opportunities"' },
  {
    file: 'components/screener/EdgeBooksVerify.tsx',
    routes: ['opportunities/drawer', 'opportunities/signal', 'edge', 'calibration'],
    marker: 'data-field="books-proof"',
  },
  // PR 5.6: one EdgeDetail, full on the edge page and compact in the drawer (CQ P2-5)
  { file: 'components/screener/EdgeDetail.tsx', routes: ['edge', 'opportunities/drawer'], marker: 'data-field="edge-detail"' },
  { file: 'components/screener/CalibrationPanel.tsx', routes: ['calibration'], marker: 'data-zone="calibration-market"' },
  { file: 'components/screener/TamperDemo.tsx', routes: ['how-it-works'], marker: 'data-field="tamper-demo"' },
  {
    file: 'components/ui/TradeTicket.tsx',
    routes: ['components', 'opportunities/drawer', 'opportunities/signal', 'edge', 'calibration'],
    marker: 'data-field="trade-ticket"',
  },
  { file: 'components/ui/LegList.tsx', routes: ['components', 'opportunities/drawer', 'edge'], marker: 'data-field="leg-list"' },
  { file: 'components/ui/MathLine.tsx', routes: ['components', 'opportunities/drawer', 'edge'], marker: 'data-field="maths"' },
  { file: 'components/record/TrackRecord.tsx', routes: ['track-record', 'track-record/public'], marker: 'rec-panel' },
  { file: 'components/record/TrackRecordView.tsx', routes: ['track-record', 'track-record/public'], marker: 'data-field="record-sub"' },
  { file: 'components/zones/MarketDetailView.tsx', routes: DETAIL, marker: 'data-zone="detail-view"' },
  // PR 5.4: the ONE market view (both routes), its row chips and its async data boundary
  { file: 'components/market/MarketView.tsx', routes: DETAIL, marker: 'data-zone="market-view"' },
  {
    file: 'components/market/RowOppChips.tsx',
    routes: ['market/survival', 'market/touch', 'market/categorical', 'market/deadline-cdf', 'watchlist'],
    marker: 'data-field="row-opps"',
  },
  {
    file: 'components/market/MarketPage.tsx',
    routes: [],
    unchecked: 'The async data boundary (the probed serve and the opportunities read); the gallery renders the MarketView it returns from fixtures instead.',
  },
  { file: 'components/zones/BinaryDetailView.tsx', routes: ['market/binary'], marker: 'data-field="probability"' },
  { file: 'components/zones/TouchDetailView.tsx', routes: ['market/touch'], marker: 'data-chart="touch-ladder"' },
  { file: 'components/zones/TouchProbabilityTable.tsx', routes: ['market/touch'], marker: 'touch-table' },
  { file: 'components/zones/CategoricalDetailView.tsx', routes: ['market/categorical', 'watchlist'], marker: 'data-field="categorical-table"' },
  { file: 'components/zones/DeadlineCdfDetailView.tsx', routes: ['market/deadline-cdf'], marker: 'data-field="timing-bars"' },
  { file: 'components/zones/BucketGuard.tsx', routes: ['market/bucket-guarded'], marker: 'data-field="raw-buckets-table"' },
  { file: 'components/zones/ShapeNotice.tsx', routes: ['components', 'market/bucket-guarded', 'market/deadline-cdf'], marker: 'shape-notice' },
  { file: 'components/zones/BoundOnlyList.tsx', routes: ['components'], marker: 'data-field="bound-only"' },
  { file: 'components/zones/SettlementConsensus.tsx', routes: ['components'], marker: 'settle-zone' },
  { file: 'components/zones/LadderThresholdTable.tsx', routes: ['market/survival', 'market/bucket'], marker: 'data-field="ladder"' },
  // the chart kit (PR 5.2): every chart on the charts page; the ported ones also where the market pages use them
  { file: 'components/charts/ChartShell.tsx', routes: ['charts', ...CHARTS_LIVE], marker: 'data-field="chart-data"' },
  { file: 'components/charts/ChartFrame.tsx', routes: ['charts', ...CHARTS_LIVE], marker: 'class="ck-frame" role="img"' },
  { file: 'components/charts/ChartStepper.tsx', routes: ['charts', ...CHARTS_LIVE], marker: 'data-field="chart-stepper"' },
  { file: 'components/charts/Sparkline.tsx', routes: ['charts', 'watchlist', ...HOME, 'components'], marker: 'data-chart="sparkline"' },
  { file: 'components/charts/PriceHistoryChart.tsx', routes: ['charts', ...DETAIL], marker: 'data-field="history-chart"' },
  { file: 'components/charts/DistributionChart.tsx', routes: ['charts', 'market/survival', 'market/bucket'], marker: 'data-chart="distribution-cdf"' },
  { file: 'components/charts/TimingCurveChart.tsx', routes: ['charts'], marker: 'data-chart="timing-curve"' },
  { file: 'components/charts/TouchLadderChart.tsx', routes: ['charts', 'market/touch'], marker: 'data-chart="touch-ladder"' },
  { file: 'components/charts/CategoricalBars.tsx', routes: ['charts', 'market/categorical', 'watchlist'], marker: 'data-chart="categorical-bars"' },
  { file: 'components/charts/DepthLadder.tsx', routes: ['charts', 'edge', 'opportunities/drawer'], marker: 'data-chart="depth-ladder"' },
  { file: 'components/charts/SpellTimeline.tsx', routes: ['charts', 'edge', 'opportunities/drawer'], marker: 'data-chart="spell-timeline"' },
  { file: 'components/charts/ReliabilityDiagram.tsx', routes: ['charts', 'calibration'], marker: 'data-chart="reliability"' },
  { file: 'components/charts/RecordBars.tsx', routes: ['charts'], marker: 'data-chart="record-bars"' },
  { file: 'components/zones/TrendHistory.tsx', routes: DETAIL, marker: 'data-field="trend-history"' },
  { file: 'components/zones/ConfidenceBasis.tsx', routes: DETAIL, marker: 'data-field="confidence"' },
  { file: 'components/zones/VolumeCard.tsx', routes: [...MARKETS_NO_GUARD, 'watchlist'], marker: 'data-field="volume-card"' },
  {
    file: 'components/zones/HashVerify.tsx',
    routes: [...DETAIL, 'opportunities/drawer', 'opportunities/signal', 'edge', 'calibration', 'how-it-works'],
    marker: 'class="hashverify"',
  },
  { file: 'components/zones/DetailFreshness.tsx', routes: DETAIL, marker: 'data-field="freshness"' },
  { file: 'components/zones/RefreshButton.tsx', routes: DETAIL, marker: 'data-field="refresh-btn"' },
  { file: 'components/zones/AddToWatchlist.tsx', routes: ['components', ...MARKETS], marker: 'data-field="add-to-watchlist"' },
  { file: 'components/zones/WatchlistRail.tsx', routes: ['components', 'watchlist'], marker: 'data-zone="rail' },
  { file: 'components/zones/WatchlistRows.tsx', routes: ['watchlist', 'watchlist/org'], marker: 'wl-row' },
  { file: 'components/zones/PriceAge.tsx', routes: DETAIL, marker: 'data-field="price-age"' },
  { file: 'components/zones/PendingNotice.tsx', routes: ['watchlist/org'], marker: 'data-field="pending-notice"' },
  { file: 'components/zones/PendingMembers.tsx', routes: ['watchlist/org'], marker: 'data-field="pending-panel"' },
];

/** UI pieces added by the Phase 4 PRs (4.1–4.7), each with where the gallery shows it and a marker from its markup. */
export interface FeatureEntry {
  name: string;
  pr: string;
  routes: string[];
  marker: string;
}

export const FEATURES: FeatureEntry[] = [
  { name: 'Hurdle links (your hurdle, %/yr)', pr: '4.3', routes: HOME, marker: 'data-field="hurdle"' },
  { name: 'Below-hurdle chip', pr: '4.3', routes: ['opportunities'], marker: 'data-field="below-hurdle"' },
  { name: 'Dust count and toggle', pr: '4.3', routes: ['opportunities', 'opportunities/all'], marker: 'data-field="dust-count"' },
  { name: 'Dust row (fees exceed the edge)', pr: '4.3', routes: ['opportunities/all'], marker: 'data-field="dust"' },
  { name: 'Exposure groups', pr: '4.4', routes: HOME, marker: 'data-field="exposure-groups"' },
  { name: 'Exposure line on a card', pr: '4.4', routes: HOME, marker: 'data-field="exposure">' },
  { name: 'Price age beside a quote', pr: '4.6', routes: DETAIL, marker: 'data-field="price-age"' },
  { name: 'Top-up ticket lines (guaranteed)', pr: '4.2', routes: ['opportunities/drawer', 'edge'], marker: 'data-field="buy-line"' },
  { name: 'Top-up ticket line (statistical)', pr: '4.2', routes: ['opportunities/signal', 'calibration'], marker: 'data-field="buy-line"' },
  {
    name: 'Fee model line (worst of two)',
    pr: '4.2',
    routes: ['opportunities/drawer', 'opportunities/signal', 'edge', 'calibration'],
    marker: 'data-field="fee-line"',
  },
  { name: 'Window bounds', pr: '4.7', routes: ['market/deadline-cdf'], marker: 'data-field="window-bounds"' },
  { name: 'Window hazard', pr: '4.7', routes: ['market/deadline-cdf'], marker: 'data-field="window-hazard"' },
  { name: 'Record hit rate with Wilson interval', pr: '4.5', routes: ['track-record'], marker: 'data-field="hit-rate-' },
  { name: 'Record alpha with confidence interval', pr: '4.5', routes: ['track-record'], marker: 'data-field="alpha-' },
  { name: 'Record small-n verdict', pr: '4.5', routes: ['track-record'], marker: 'data-field="verdict-' },
  // PR 6.4: the neutral UMA resolution chip (StateChip ResolutionChip) wherever a leg, edge, signal or score shows
  {
    name: 'Resolution proposed chip (card, leg, edge)',
    pr: '6.4',
    routes: ['opportunities', 'opportunities/drawer', 'edge'],
    marker: 'data-field="resolution-proposed"',
  },
  { name: 'Resolution proposed chip (signal)', pr: '6.4', routes: ['opportunities/signal', 'calibration'], marker: 'data-field="resolution-proposed"' },
  { name: 'Resolution disputed: untradable edge', pr: '6.4', routes: ['opportunities/all'], marker: 'data-field="resolution-disputed"' },
  { name: 'Resolution chip on market tables', pr: '6.4', routes: ['market/binary', 'market/deadline-cdf'], marker: 'data-field="resolution-proposed"' },
  { name: 'Resolution chip on a record row', pr: '6.4', routes: ['track-record'], marker: 'data-field="resolution-proposed"' },
  // audit closure (2026-12-19): the guarantee in one sentence (PR P1-7) on the cards, in the drawer and on the edge page
  { name: 'Record: last 7 days, what we flagged, what paid', pr: 'P1-3', routes: ['track-record', 'track-record/public'], marker: 'data-field="record-week"' },
  { name: 'Why the legs never all lose', pr: 'P1-7', routes: [...HOME, 'opportunities/drawer', 'edge'], marker: 'data-field="why-line"' },
];
