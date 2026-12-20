// lib/csp.mjs — the nonce-based Content Security Policy (PR 5.9, security audit item 5, plan 10.7 row 5.9). Pure: the
// middleware builds one per page request and sends it as Content-Security-Policy-REPORT-ONLY, so the browser reports
// what it would block (console messages) and blocks nothing. Phase 7 enforces it once a full walk of the gallery, the
// preview and prod shows zero reports (rollback: back to Report-Only).
//
// How the nonce reaches the scripts (Next 15 guide "Content Security Policy"): the middleware sets the policy on the
// REQUEST headers too; while rendering, Next reads `content-security-policy` or, failing that,
// `content-security-policy-report-only` from the request, extracts 'nonce-…' and puts it on its framework, page and
// inline scripts. That only happens in a dynamic render (no nonce exists at build time), so every page this applies to
// renders per request: the app group and the gallery are force-dynamic, and the auth pages became dynamic in PR 5.9.
//
// The policy that is ENFORCED today stays in next.config.mjs (frame-ancestors, base-uri, form-action, object-src: no
// nonce needed). Two directives are left out of this Report-Only policy on purpose: browsers ignore
// `frame-ancestors` and `upgrade-insecure-requests` in a report-only policy and print a console warning for each,
// which would make the "zero CSP messages" bar unreachable. Phase 7 adds them back when it enforces.

export const CSP_REPORT_ONLY_HEADER = 'Content-Security-Policy-Report-Only';
export const NONCE_HEADER = 'x-nonce';

/**
 * A fresh nonce: 16 random bytes (128 bits), base64. One per request, never reused.
 * @param {(a: Uint8Array) => Uint8Array} [fill] defaults to the Web Crypto CSPRNG
 */
export function makeNonce(fill = (a) => globalThis.crypto.getRandomValues(a)) {
  const bytes = fill(new Uint8Array(16));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** The https and wss origins of the Supabase project (the sign-in forms talk to it from the browser), or []. */
export function supabaseOrigins(url) {
  try {
    const u = new URL(String(url ?? ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return [];
    return [u.origin, `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}`];
  } catch {
    return [];
  }
}

/**
 * The policy text for one request.
 * @param {{ nonce: string, supabaseUrl?: string, dev?: boolean }} o
 *   dev: `next dev` needs eval for its fast refresh; a production build never gets it.
 */
export function buildCsp({ nonce, supabaseUrl, dev = false }) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(String(nonce ?? ''))) throw new Error('buildCsp: nonce must be base64');
  const n = `'nonce-${nonce}'`;
  const directives = [
    ['default-src', "'self'"],
    // 'strict-dynamic': scripts Next loads from a nonced script are trusted; host lists are ignored by CSP3 browsers
    ['script-src', "'self'", n, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    // <style> elements need the nonce; style="" attributes (chart geometry, skeleton widths) cannot carry one
    ['style-src-elem', "'self'", n],
    ['style-src-attr', "'unsafe-inline'"],
    ['img-src', "'self'", 'data:', 'blob:'],
    ['font-src', "'self'"],
    ['connect-src', "'self'", ...supabaseOrigins(supabaseUrl)],
    ['manifest-src', "'self'"],
    ['frame-src', "'none'"],
    ['worker-src', "'self'"],
    ['object-src', "'none'"],
    ['base-uri', "'self'"],
    ['form-action', "'self'"],
  ];
  return directives.map((d) => d.join(' ')).join('; ');
}

/**
 * The policy for the STATIC public pages (/welcome, /how-it-works, /terms and the metadata files; lib/public-paths.mjs,
 * plan 6.1). They are prerendered at build time, when no request exists, so Next cannot put a nonce on their scripts
 * (Next 15 guide "Content Security Policy": nonces require dynamic rendering). A nonce policy there would report every
 * framework script. This variant allows same-origin and inline scripts and style elements instead, and keeps every
 * other directive of buildCsp. Acceptable for these pages: they carry no user data, no session and no forms. Phase 7
 * may replace 'unsafe-inline' with build-time hashes (Next's experimental SRI) when it enforces the policy.
 * @param {{ supabaseUrl?: string, dev?: boolean }} [o]
 */
export function buildStaticCsp({ supabaseUrl, dev = false } = {}) {
  const directives = [
    ['default-src', "'self'"],
    ['script-src', "'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : [])],
    ['style-src-elem', "'self'", "'unsafe-inline'"],
    ['style-src-attr', "'unsafe-inline'"],
    ['img-src', "'self'", 'data:', 'blob:'],
    ['font-src', "'self'"],
    ['connect-src', "'self'", ...supabaseOrigins(supabaseUrl)],
    ['manifest-src', "'self'"],
    ['frame-src', "'none'"],
    ['worker-src', "'self'"],
    ['object-src', "'none'"],
    ['base-uri', "'self'"],
    ['form-action', "'self'"],
  ];
  return directives.map((d) => d.join(' ')).join('; ');
}

/** Pages get the policy; API routes answer JSON and are left alone. @param {string} pathname */
export function cspApplies(pathname) {
  return typeof pathname === 'string' && pathname !== '/api' && !pathname.startsWith('/api/');
}
