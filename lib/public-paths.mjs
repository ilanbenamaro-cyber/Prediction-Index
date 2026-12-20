// lib/public-paths.mjs — what a signed-out visitor may open (ruling R1, plan 6.1). Pure, zero imports.
//
// Two lists, both matched by EXACT path (never a prefix: /welcomex, /terms/x and /terms/../ are not public):
//   PUBLIC_STATIC_PATHS — static pages and metadata files. The middleware lets them through without reading the session
//     (they are prerendered at build time and never read Supabase), with the nonce-free report-only CSP (lib/csp.mjs).
//   /track-record — public only while flags.publicTrackRecord is on (owner item O5). It renders per request (it shows
//     the signed-in view to a member), so the middleware still refreshes the session; it just does not redirect.
// Everything else stays gated (ruling R1): signed out, `/` goes to /welcome and every other path to /login?next=.
// scripts/gates/verify-2c1-authgate.mjs asserts both lists against a running server.

/** Public pages: the landing page, the method page and the terms. */
export const PUBLIC_PAGES = Object.freeze(['/welcome', '/how-it-works', '/terms']);

/** Metadata files served from app/ (robots.ts, sitemap.ts, opengraph-image.tsx). */
export const PUBLIC_METADATA = Object.freeze(['/robots.txt', '/sitemap.xml', '/opengraph-image']);

/** Every static public path. */
export const PUBLIC_STATIC_PATHS = Object.freeze([...PUBLIC_PAGES, ...PUBLIC_METADATA]);

/** The password reset pages (SEC S-12; app/(auth)/reset-password). They render per request (the session is refreshed as
 *  usual, the update page needs it), but a signed-out visitor is never redirected, and a signed-in one is not either
 *  (the update page holds the recovery session). Exact paths. */
export const PASSWORD_RESET_PATHS = Object.freeze(['/reset-password', '/reset-password/update']);

/** The public track record's path (public only with the flag on). */
export const PUBLIC_RECORD_PATH = '/track-record';

/** Where a signed-out visitor to `/` goes. */
export const SIGNED_OUT_HOME = '/welcome';

/** A static public path (exact match). @param {unknown} pathname */
export function isPublicStaticPath(pathname) {
  return typeof pathname === 'string' && PUBLIC_STATIC_PATHS.includes(pathname);
}

/**
 * May a signed-out visitor open this path? Exact match only.
 * @param {unknown} pathname @param {{ publicTrackRecord?: boolean }} [flags]
 */
export function isPublicPath(pathname, flags = {}) {
  return (
    isPublicStaticPath(pathname) ||
    (typeof pathname === 'string' && PASSWORD_RESET_PATHS.includes(pathname)) ||
    (flags?.publicTrackRecord === true && pathname === PUBLIC_RECORD_PATH)
  );
}

/** The public pages a crawler may index, in sitemap order (the record joins with the flag). @param {{ publicTrackRecord?: boolean }} [flags] */
export function indexablePaths(flags = {}) {
  return flags?.publicTrackRecord === true ? [...PUBLIC_PAGES, PUBLIC_RECORD_PATH] : [...PUBLIC_PAGES];
}

/**
 * robots.txt rules: crawl the public pages and the share image, nothing else (the app is behind sign-in anyway; this
 * keeps crawlers off the login redirects). Allow rules are the more specific match, so they win over `Disallow: /`.
 * @param {string} origin the site origin, no trailing slash @param {{ publicTrackRecord?: boolean }} [flags]
 */
export function robotsRules(origin, flags = {}) {
  return {
    rules: [{ userAgent: '*', allow: [...indexablePaths(flags), '/opengraph-image'], disallow: '/' }],
    sitemap: `${origin}/sitemap.xml`,
  };
}
