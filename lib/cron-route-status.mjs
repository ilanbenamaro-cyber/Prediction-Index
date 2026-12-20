// lib/cron-route-status.mjs — pure helpers shared by middleware.ts and the edge cron routes.

/** Fail loud: 200 only for a complete run; an aborted (or unknown) run is 503 so the cron shows red. */
export function httpStatusForRun(summary) {
  return summary && summary.status === 'complete' ? 200 : 503;
}

/** /api/score: 200 only for a complete run with zero errors (a malformed signal must show red even though the
 *  valid rows were written). The shared httpStatusForRun stays unchanged. */
export function httpStatusForScore(summary) {
  return summary && summary.status === 'complete' && summary.errors === 0 ? 200 : 503;
}

const exact = (pathname, base) => pathname === base || pathname.startsWith(`${base}/`);

/**
 * Routes whose OWN auth governs them (not the session cookie) — never session-redirected:
 *   /api/market   = verified market data; the handler accepts a signed-in session or the CRON_SECRET bearer;
 *   /api/snapshot = the daily cron, gated by CRON_SECRET bearer in the route handler;
 *   /api/backfill = the per-market history backfill, same CRON_SECRET bearer gate;
 *   /api/scan, /api/universe, /api/calibration-refresh, /api/score = the edge/calibration/scoring crons, CRON_SECRET bearer.
 * Every entry is an exact path or a sub-path only (a prefix match would also cover e.g. /api/marketx or /api/scanner).
 */
export const NON_SESSION_API_PATHS = Object.freeze(['/api/market', '/api/snapshot', '/api/backfill', '/api/scan',
  '/api/universe', '/api/calibration-refresh', '/api/score']); // test/cron-wiring.test.js: each has a route file

/**
 * Public, unauthenticated routes, matched by EXACT path only (no sub-paths):
 *   /api/health = cron heartbeat ages for the health workflow (ruling R5); no payloads, no secrets.
 */
export const PUBLIC_EXACT_API_PATHS = Object.freeze(['/api/health']);

export function isNonSessionApiPath(pathname) {
  return PUBLIC_EXACT_API_PATHS.includes(pathname) || NON_SESSION_API_PATHS.some((base) => exact(pathname, base));
}

/**
 * An API path (`/api` or under it). The middleware answers an UNAUTHENTICATED request to a session-gated API path with
 * 401 JSON `{error:'unauthorized'}` (no-store) instead of the page redirect to /login (PR 6.3): a script, a fetch() or a
 * download gets a status it can read, not a login page with 200. Pages keep the redirect.
 */
export function isApiPath(pathname) {
  return pathname === '/api' || (typeof pathname === 'string' && pathname.startsWith('/api/'));
}
