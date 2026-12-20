// lib/page-titles.mjs — the <title> of every route (FE P1-9, WCAG 2.4.2: tabs, history and screen readers can tell
// pages apart). The root layout applies lib/brand.mjs TITLE_TEMPLATE, so a page sets only its own part. Static pages
// export `metadata = { title: TITLES.<key> }`; the market, edge and calibration pages build theirs from the record
// they already read (the gamma title, never a slug turned into words). test/meta-and-states.test.js checks that
// every route in ROUTE_TITLES has a distinct title and that each page file uses its key. Pure, zero imports.

export const TITLES = {
  home: 'Opportunities',
  markets: 'Markets',
  watchlist: 'Watchlist',
  trackRecord: 'Track record',
  alerts: 'Alerts',
  howItWorks: 'How it works',
  welcome: 'Welcome',
  terms: 'Terms',
  login: 'Sign in',
  signup: 'Accept your invite',
  resetPassword: 'Reset password',
  resetPasswordUpdate: 'Choose a new password',
  notFound: 'Not found',
  gallery: 'UI gallery',
  // fallbacks when a record has no usable title (never the slug or id in words)
  market: 'Market',
  edge: 'Guaranteed edge',
  calibration: 'Calibration',
};

const MAX = 90;
const clean = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
const clip = (s) => (s.length > MAX ? `${s.slice(0, MAX - 1).trimEnd()}…` : s);

/** A stored title, or '' when it is missing or is just the slug/id echoed back (the record had no real name). */
function realTitle(name, slugOrId) {
  const n = clean(name);
  if (!n) return '';
  if (slugOrId != null && n === String(slugOrId)) return '';
  if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(n)) return ''; // slug-shaped text is not a title
  return clip(n);
}

/** The heading of the app shell's error boundary (app/(app)/error.tsx; the gallery shows the same). */
export const APP_ERROR_TITLE = 'Couldn’t load this page';

/** /markets?m=<slug>: the record's gamma event title. `shown` is the page's own heading (lib/format-detail.mjs
 *  marketTitle: asset.title with its "___" blank filled, PR 5.4), so the tab and the h1 say the same thing; without
 *  it, asset.title (schema 2.7.0) then the stored name. */
export function marketTitle(record, slug, shown = null) {
  return realTitle(shown, slug) || realTitle(record?.asset?.title, slug) || realTitle(record?.asset?.name, slug) || TITLES.market;
}

/** /edge/<id>: the edge's event title, marked as an edge so it differs from the same event's market tab. `shown` is the
 *  page's own heading (lib/format-detail.mjs edgeHeading: the "___" blank filled, VX P1-14), so tab and h1 agree. */
export function edgeTitle(edge, id, shown = null) {
  const t = realTitle(shown, id) || realTitle(edge?.eventTitle, id);
  return t ? `Edge: ${t}` : TITLES.edge;
}

/** /calibration/<marketId>: the market's question (what the page's h1 shows), else its event title. */
export function calibrationTitle(d, marketId) {
  const t = realTitle(d?.market?.question, marketId) || realTitle(d?.eventTitle, marketId);
  return t ? `Calibration: ${t}` : TITLES.calibration;
}

/**
 * Every route and its title key (dynamic routes: the fallback key; their record-based titles are checked by the
 * functions above). `file` is the module that sets the title.
 */
export const ROUTE_TITLES = [
  { route: '/', key: 'home', file: 'app/(app)/page.tsx' },
  { route: '/markets', key: 'markets', file: 'app/(app)/markets/page.tsx' },
  { route: '/markets?m=<slug>', key: 'market', file: 'app/(app)/markets/page.tsx', dynamic: 'marketTitle' },
  { route: '/watchlist', key: 'watchlist', file: 'app/(app)/watchlist/page.tsx' },
  { route: '/edge/<id>', key: 'edge', file: 'app/(app)/edge/[id]/page.tsx', dynamic: 'edgeTitle' },
  { route: '/calibration/<id>', key: 'calibration', file: 'app/(app)/calibration/[marketId]/page.tsx', dynamic: 'calibrationTitle' },
  { route: '/track-record', key: 'trackRecord', file: 'app/(record)/track-record/page.tsx' },
  { route: '/alerts', key: 'alerts', file: 'app/(app)/alerts/page.tsx' },
  { route: '/how-it-works', key: 'howItWorks', file: 'app/(public)/how-it-works/page.tsx' },
  { route: '/welcome', key: 'welcome', file: 'app/(public)/welcome/page.tsx' },
  { route: '/terms', key: 'terms', file: 'app/(public)/terms/page.tsx' },
  { route: '/login', key: 'login', file: 'app/(auth)/login/layout.tsx' },
  { route: '/signup', key: 'signup', file: 'app/(auth)/signup/layout.tsx' },
  { route: '/reset-password', key: 'resetPassword', file: 'app/(auth)/reset-password/page.tsx' },
  { route: '/reset-password/update', key: 'resetPasswordUpdate', file: 'app/(auth)/reset-password/update/page.tsx' },
  { route: '/<anything else>', key: 'notFound', file: 'app/(app)/not-found.tsx' },
  { route: '/dev/gallery', key: 'gallery', file: 'app/(gallery)/dev/gallery/layout.tsx' },
];
