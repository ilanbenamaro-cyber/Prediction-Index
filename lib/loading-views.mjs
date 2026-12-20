// lib/loading-views.mjs — what each app/(app)/**/loading.tsx shows: the page's own title, the words a screen reader
// hears while it waits, and the skeleton layout (components/ui/PageSkeleton.tsx). One table, so the gallery's loading
// page and test/meta-and-states.test.js see exactly what the routes stream. Every (app) route has its own entry:
// app/(app)/loading.tsx is the home's, and Next falls back to the nearest boundary, so a route without one would
// flash the Opportunities skeleton (the test checks the files exist). The track record (app/(record), PR 6.1) keeps its
// own; the static public pages (app/(public)) are prerendered and have no loading state. Pure.
import { TITLES } from './page-titles.mjs';

export const LOADING_VIEWS = {
  home: { file: 'app/(app)/loading.tsx', title: TITLES.home, label: 'Loading opportunities', layout: 'cards' },
  markets: { file: 'app/(app)/markets/loading.tsx', title: TITLES.markets, label: 'Loading markets', layout: 'list' },
  watchlist: { file: 'app/(app)/watchlist/loading.tsx', title: TITLES.watchlist, label: 'Loading your watchlist', layout: 'detail' },
  edge: { file: 'app/(app)/edge/[id]/loading.tsx', title: 'Opportunity', label: 'Loading this opportunity', layout: 'detail' },
  calibration: { file: 'app/(app)/calibration/[marketId]/loading.tsx', title: TITLES.calibration, label: 'Loading the calibration page', layout: 'detail' },
  notFound: { file: 'app/(app)/[...missing]/loading.tsx', title: TITLES.notFound, label: 'Loading', layout: 'list' },
  trackRecord: { file: 'app/(record)/track-record/loading.tsx', title: TITLES.trackRecord, label: 'Loading the track record', layout: 'record' },
  alerts: { file: 'app/(app)/alerts/loading.tsx', title: TITLES.alerts, label: 'Loading your alerts', layout: 'list' },
};
