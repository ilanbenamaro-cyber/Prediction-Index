// middleware.ts — the auth GATE that replaces the Vercel deployment-protection
// wall. Runs on every matched request: refreshes the Supabase session cookie AND
// blocks unauthenticated access to the app.
//
// NEGATIVE guarantee (the security-critical half — see scripts/gates/verify-2c1-authgate.mjs):
//   no session + a protected route  → 307 redirect to /login?next=<path+query> (renders no dashboard; FE P1-10);
//   no session + a session-gated /api/ path → 401 JSON {error:'unauthorized'}, no-store (PR 6.3: e.g. /api/search,
//                                      /api/export/*.csv; a client gets a status, not a login page).
//   session + /login                → redirect to a same-origin `next` (lib/safe-next.mjs), else /  (already in).
// Non-session API exceptions (the middleware must NOT redirect these to /login —
// each governs its own auth, exact paths only): /api/market (session or CRON_SECRET
// bearer, checked in the handler), the CRON_SECRET-bearer cron routes, and the public
// /api/health (ages only; exact path) — see lib/cron-route-status.mjs.
// PUBLIC surface (ruling R1, plan 6.1; lib/public-paths.mjs, exact paths only):
//   static public pages and metadata (/welcome, /how-it-works, /terms, /robots.txt, /sitemap.xml, /opengraph-image)
//     → served with no session read at all (prerendered; they never touch Supabase) and the nonce-free CSP;
//   /track-record while flags.publicTrackRecord is on → the session is refreshed as usual, but no redirect;
//   the password reset pages (/reset-password, /reset-password/update; SEC S-12) → the same, for signed-in visitors too;
//   signed out, `/` → /welcome (the landing page, no `next`); every other gated path → /login?next= as before.
// UI gallery (PR 5.0): /dev/gallery and /dev/gallery/... skip the gate ONLY when UI_GALLERY === 'on' (local
// .env.local); with the flag off (Vercel) they take the normal gate below, and the gallery itself 404s
// (lib/ui-gallery.mjs).
// CSP (PR 5.9): every page response (not /api/*) carries a per-request nonce policy as
// Content-Security-Policy-Report-Only (lib/csp.mjs), and the same policy plus x-nonce on the request so Next puts the
// nonce on its scripts. Report-only: it blocks nothing yet; the enforced headers stay in next.config.mjs.
// Uses the ANON key only; never the service-role key.
//
// RUNTIME: Node.js (not Edge). Edge middleware did not materialize NEXT_PUBLIC_*
// at runtime (the build-time inlining gap); the Node runtime reads the real
// process.env, so the env resolves deterministically. Stable since Next 15.5.0.
import { type NextRequest, NextResponse } from 'next/server';
import { createServerClient, type SetAllCookies } from '@supabase/ssr';
import { isApiPath, isNonSessionApiPath } from '@/lib/cron-route-status.mjs';
import { loginNextParam, safeNext } from '@/lib/safe-next.mjs';
import { galleryBypassesGate } from '@/lib/ui-gallery.mjs';
import { CSP_REPORT_ONLY_HEADER, NONCE_HEADER, buildCsp, buildStaticCsp, cspApplies, makeNonce } from '@/lib/csp.mjs';
import { isPublicPath, isPublicStaticPath, SIGNED_OUT_HOME } from '@/lib/public-paths.mjs';
import { flags } from '@/lib/flags.mjs';

type Csp = { nonce: string; value: string } | null;

/** One nonce per request, for pages only. */
function cspFor(request: NextRequest): Csp {
  if (!cspApplies(request.nextUrl.pathname)) return null;
  const nonce = makeNonce();
  const value = buildCsp({ nonce, supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL, dev: process.env.NODE_ENV !== 'production' });
  return { nonce, value };
}

/** NextResponse.next() carrying the policy: on the request (Next reads the nonce from it) and on the response. */
function nextWithCsp(request: NextRequest, csp: Csp): NextResponse {
  if (!csp) return NextResponse.next({ request });
  const headers = new Headers(request.headers);
  headers.delete('content-security-policy'); // Next prefers this one; a client-sent value must never pick the nonce
  headers.set(NONCE_HEADER, csp.nonce);
  headers.set(CSP_REPORT_ONLY_HEADER, csp.value);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(CSP_REPORT_ONLY_HEADER, csp.value);
  return response;
}

/** A static public page or file: no session read, no nonce (it was rendered at build time), the static policy. */
function publicStatic(): NextResponse {
  const response = NextResponse.next();
  response.headers.set(CSP_REPORT_ONLY_HEADER, buildStaticCsp({ supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL, dev: process.env.NODE_ENV !== 'production' }));
  return response;
}

export async function middleware(request: NextRequest) {
  // Fixture-only gallery, flag on: no session read, no redirect (exact prefix match; flag off → the gate below).
  if (galleryBypassesGate(request.nextUrl.pathname)) return nextWithCsp(request, cspFor(request));
  // Static public pages and metadata files (exact paths): never the session, never Supabase.
  if (isPublicStaticPath(request.nextUrl.pathname)) return publicStatic();
  const csp = cspFor(request);
  let response = nextWithCsp(request, csp);

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) {
    throw new Error(
      'middleware: NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY missing at runtime — the auth gate cannot initialize',
    );
  }

  const supabase = createServerClient(
    url,
    anon,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: Parameters<SetAllCookies>[0], headers: Parameters<SetAllCookies>[1]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = nextWithCsp(request, csp);
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
          // @supabase/ssr (0.12.x) passes no-store cache headers with the first cookie write: a response that sets
          // auth cookies must never be cached and replayed to another user.
          Object.entries(headers ?? {}).forEach(([key, value]) => response.headers.set(key, value));
        },
      },
    },
  );

  // getClaims() VERIFIES the access token (never trust a bare getSession() for an authorization decision): locally
  // against the project's JWKS when the token is asymmetrically signed (both projects list an ES256 key, checked
  // 2026-12-18), otherwise by a live getUser() call. Like getUser() it refreshes an expired session first (setAll
  // above writes the new cookies). It cannot see a session revoked elsewhere until the JWT expires; mutations keep
  // their own live getUser() check (FE P1-4).
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const user = !claimsError && claimsData?.claims?.sub ? claimsData.claims : null;
  const { pathname, search } = request.nextUrl;
  const isAuthRoute = pathname === '/login' || pathname.startsWith('/login/')
    || pathname === '/signup' || pathname.startsWith('/signup/'); // invite-acceptance (Enh 6)
  // Routes whose OWN auth governs them (not the session cookie) — see lib/cron-route-status.mjs.
  const isNonSessionApi = isNonSessionApiPath(pathname);

  // Signed out: `/` is the landing page's job; a public path (the flag-on record) renders its public view.
  if (!user && pathname === '/') return NextResponse.redirect(new URL(SIGNED_OUT_HOME, request.nextUrl.origin));
  if (!user && !isAuthRoute && !isNonSessionApi && !isPublicPath(pathname, flags)) {
    if (isApiPath(pathname)) {
      return new NextResponse(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    }
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/login';
    loginUrl.search = ''; // stray params never leak onto /login; the deep link travels only as `next`
    const next = loginNextParam(pathname, search);
    if (next) loginUrl.searchParams.set('next', next);
    return NextResponse.redirect(loginUrl);
  }
  if (user && isAuthRoute) {
    const target = safeNext(request.nextUrl.searchParams.get('next'));
    return NextResponse.redirect(new URL(target, request.nextUrl.origin));
  }
  return response;
}

export const config = {
  // Node.js runtime (stable since Next 15.5.0): real process.env access, so
  // NEXT_PUBLIC_* resolves at runtime (Edge did not materialize it). Gate logic
  // is unchanged — only the runtime + env-reading mechanism.
  runtime: 'nodejs',
  // Run on everything except Next's static output and the listed static files. Exclusions are anchored
  // (a trailing `/` or `$`), never a generic file-extension pattern, so dynamic routes always pass the gate.
  // There is no public/ directory; favicon.ico is the browser's automatic request (no route serves it). icon.svg and
  // manifest.webmanifest are the static app/icon.svg and app/manifest.ts files (public per ruling R1: the sign-in page
  // needs its icon before there is a session). A new public/ or metadata file gets its own anchored entry here.
  matcher: ['/((?!_next/static/|_next/image$|favicon\\.ico$|icon\\.svg$|manifest\\.webmanifest$).*)'],
};
