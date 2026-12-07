// lib/cron-route-status.mjs — pure helpers shared by middleware.ts and the edge cron routes.

/** Fail loud: 200 only for a complete run; an aborted (or unknown) run is 503 so the cron shows red. */
export function httpStatusForRun(summary) {
  return summary && summary.status === 'complete' ? 200 : 503;
}

const exact = (pathname, base) => pathname === base || pathname.startsWith(`${base}/`);

/**
 * Routes whose OWN auth governs them (not the session cookie) — never session-redirected:
 *   /api/market   = public verified market data (no-store);
 *   /api/snapshot = the daily cron, gated by CRON_SECRET bearer in the route handler;
 *   /api/backfill = the per-market history backfill, same CRON_SECRET bearer gate;
 *   /api/scan, /api/universe, /api/calibration-refresh, /api/score = the edge/calibration/scoring crons, CRON_SECRET bearer — exact path or a sub-path
 *   only (a prefix match would also exempt e.g. /api/scanner).
 */
export function isNonSessionApiPath(pathname) {
  return pathname.startsWith('/api/market')
    || pathname.startsWith('/api/snapshot')
    || pathname.startsWith('/api/backfill')
    || exact(pathname, '/api/scan')
    || exact(pathname, '/api/universe')
    || exact(pathname, '/api/calibration-refresh')
    || exact(pathname, '/api/score');
}
