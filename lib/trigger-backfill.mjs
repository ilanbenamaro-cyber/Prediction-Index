// lib/trigger-backfill.mjs — the shared fire-and-forget kick for the /api/backfill route.
//
// One implementation used by BOTH entry points that should reconstruct a market's history:
//   • addMarket (app/(app)/actions.ts) — a user adds a market to a watchlist;
//   • DetailData (components/zones/MarketDetailView.tsx) — a user BROWSES a market (search/⌘K or a
//     direct ?m= URL), so any viewed market loads its full history, not just watchlisted ones.
// Extracted here so the two call sites can never drift. Fire-and-forget: gated by CRON_SECRET
// (skips when unset — fails closed, never runs the job open), targets a CONFIGURED base url (never
// request-derived — see selfBaseUrl below), and any failure NEVER affects the caller (history
// simply backfills later, or via the cron retry of a null/'failed' status for watched markets).
//
// SERVER-ONLY — it reads CRON_SECRET and must never reach the client bundle. Kept as a plain .mjs
// (JSDoc-typed for the .ts/.tsx callers) so it is node-unit-testable, exactly like the other
// server-lib modules (lib/cache.mjs, lib/market-history.mjs): those document the server-only
// contract in prose rather than `import 'server-only'` (which throws under node --test). The
// service-side-only import graph (Server Action + Server Component) is the fence.

/**
 * The base URL for credentialed self-calls (this module's fetch carries `Authorization: Bearer
 * CRON_SECRET`). MUST NEVER come from request-derived values (the `Host` header, `x-forwarded-
 * proto`, or `req.url` — whose origin is itself Host-derived): a header-controlled destination for a
 * credentialed fetch is a CRON_SECRET-egress surface. Only operator- or platform-set variables, in
 * this order:
 *   1. PUBLIC_APP_URL — the operator's explicit base (the mint scripts' variable; localhost in dev).
 *   2. On a Vercel PRODUCTION deployment (VERCEL_ENV=production): VERCEL_PROJECT_PRODUCTION_URL, the
 *      project's production domain. VERCEL_URL is the generated deployment URL, which Standard
 *      Deployment Protection restricts (Vercel docs: "cannot be used in conjunction with Standard
 *      Deployment Protection"), so a self-call there can be answered by the protection wall, not the
 *      route (audit 2026-12, PR 5.4).
 *   3. VERCEL_URL — previews and other environments. Deliberately NOT the production domain from a
 *      preview: a preview's self-call must never trigger a job on production.
 * @param {Record<string, string | undefined>} [env] defaults to process.env (injected by the tests)
 * @returns {string|null} the trimmed base (no trailing slash), or null if nothing is configured
 */
export function selfBaseUrl(env = process.env) {
  const trim = (/** @type {string} */ v) => v.trim().replace(/\/+$/, '');
  const host = (/** @type {string} */ v) => `https://${trim(v).replace(/^https?:\/\//, '')}`;
  if (env.PUBLIC_APP_URL?.trim()) return trim(env.PUBLIC_APP_URL);
  if (env.VERCEL_ENV === 'production' && env.VERCEL_PROJECT_PRODUCTION_URL?.trim()) return host(env.VERCEL_PROJECT_PRODUCTION_URL);
  if (env.VERCEL_URL?.trim()) return host(env.VERCEL_URL);
  return null;
}

/**
 * Kick the backfill route for a market. Every call emits a structured `[backfill-trigger]` line —
 * one `attempt`, then exactly one outcome (`skipped` with a reason, `success`, or `failure`) — so a
 * missed backfill is observable in the deployment logs (Audit F2 + the observability pass).
 * @param {string} id the event slug
 * @returns {Promise<void>}
 */
export async function triggerBackfill(id) {
  const log = (level, event, extra = {}) =>
    console[level]('[backfill-trigger]', JSON.stringify({ id, event, ...extra }));

  log('log', 'attempt');
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    log('warn', 'skipped', { reason: 'CRON_SECRET unset' }); // fail-closed: never run the job open
    return;
  }
  const base = selfBaseUrl();
  if (!base) {
    log('warn', 'skipped', { reason: 'no configured base url' }); // fail-closed: never guess a destination
    return;
  }
  try {
    const res = await fetch(`${base}/api/backfill?id=${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}` },
      cache: 'no-store',
    });
    if (res.ok) log('log', 'success', { route_status: res.status });
    else log('warn', 'failure', { route_status: res.status });
  } catch (e) {
    // fire-and-forget: a trigger failure NEVER affects the caller — but log it (the cron retries later).
    log('warn', 'failure', { error: (/** @type {Error} */ (e)).message });
  }
}
