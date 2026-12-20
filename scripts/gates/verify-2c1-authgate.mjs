// scripts/gates/verify-2c1-authgate.mjs — Phase 2c.1 auth-gate NEGATIVE proof.
//
// The gate that replaces the Vercel wall must keep people OUT, not just let you in.
// Against a running dev/preview deploy, this asserts (no session cookies) THREE lists (plan 6.1, ruling R1; PR 6.3):
//   P. PUBLIC (lib/public-paths.mjs, exact paths): every static public page and metadata file answers 200 with no
//      redirect (pages carry the disclaimer footer; robots.txt and sitemap.xml list only public pages); near-miss
//      paths (/welcomex, /terms/x, …) are NOT public; signed-out `/` → 307 to /welcome; /track-record follows
//      FLAG_PUBLIC_TRACK_RECORD (run the gate with the server's value; default off = gated);
//   1. GATED PAGES (/markets, /watchlist, /alerts, /edge/…, /calibration/…) REDIRECT to /login?next= and serve NO
//      dashboard markup;
//   2. a dynamic route whose param looks like a static file (/edge/x.png) gets the plain middleware redirect;
//   3. /api/market answers 401 with no session and no bearer, and does NOT redirect;
//   4. /api/market with the CRON_SECRET bearer is accepted (not 401, not a redirect);
//   5. GATED APIs: paths that merely share a prefix with an exempt route (/api/marketx, /api/snapshots) and the session-only API
//      routes (/api/search, /api/export/*.csv) are session-gated: 401 JSON from the middleware (PR 6.3);
//   6. every response carries the response headers set in next.config.mjs.
//
// The POSITIVE half (login → dashboard) and LOGOUT → re-protect are a real-cookie
// browser flow — verify them with Playwright or by hand (recipe in the handoff);
// this script proves the security-critical NEGATIVE that can't be eyeballed reliably.
//
//   BASE_URL=https://your-preview.vercel.app CRON_SECRET=… node scripts/gates/verify-2c1-authgate.mjs
// Exit: 0 pass · 1 a check failed (gate leaks) · 2 not run (missing BASE_URL / CRON_SECRET).
import { PUBLIC_PAGES, PUBLIC_STATIC_PATHS, PUBLIC_RECORD_PATH, SIGNED_OUT_HOME } from '../../lib/public-paths.mjs';
import { PASSWORD_RESET_PATHS } from '../../lib/public-paths.mjs';
import { readFlags } from '../../lib/flags.mjs';

const BASE = process.env.BASE_URL;
if (!BASE) {
  console.error('Set BASE_URL=https://your-dev-deploy');
  process.exit(2);
}
const CRON_BEARER = process.env.CRON_SECRET;
if (!CRON_BEARER) {
  console.error('Set CRON_SECRET (must match the server env).');
  process.exit(2);
}
const PROTECTED = process.env.PROTECTED_PATH || '/markets';
const FLAGS = readFlags(process.env);
// Optional Vercel deployment-protection bypass for automation: gets past the
// Vercel SSO wall WITHOUT disabling it, so the APP middleware still runs (the
// unauth→/login proof stays valid). No-op when the secret is absent.
const BYPASS = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
const BYPASS_HEADER = BYPASS ? { 'x-vercel-protection-bypass': BYPASS } : {};

let failures = 0;
const ok = (c, m) => {
  console.log(`${c ? '  ✓' : '  ✗ FAIL:'} ${m}`);
  if (!c) failures++;
};
const isRedirect = (s) => [301, 302, 303, 307, 308].includes(s);
const get = (path, headers = {}) => fetch(`${BASE}${path}`, { redirect: 'manual', headers: { cookie: '', ...BYPASS_HEADER, ...headers } });
const loginRedirect = (res) => isRedirect(res.status) && /\/login(\b|$)/.test(res.headers.get('location') || '');
const describe = (res) => `${res.status}${res.headers.get('location') ? ` → ${res.headers.get('location')}` : ''}`;

console.log(`\nPhase 2c.1 auth-gate NEGATIVE proof → ${BASE}\n`);

// P. the PUBLIC list: 200 without a cookie, never a redirect; exact paths only; signed-out `/` → /welcome.
for (const p of PUBLIC_STATIC_PATHS) {
  const res = await get(p);
  const body = res.status === 200 && p !== '/opengraph-image' ? await res.text() : '';
  ok(res.status === 200 && !isRedirect(res.status), `public GET ${p} → 200 (got ${describe(res)})`);
  if (PUBLIC_PAGES.includes(p)) ok(body.includes('data-field="site-footer"'), `public ${p} carries the disclaimer footer`);
  if (PUBLIC_PAGES.includes(p)) ok(!/data-zone="(rail|detail|search)"/.test(body), `public ${p} serves no dashboard markup`);
  if (p === '/robots.txt') ok(/Disallow: \/\s/.test(body) && body.includes('Allow: /welcome'), 'robots.txt allows the public pages and disallows the rest');
  if (p === '/sitemap.xml') {
    const locs = [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
    const want = FLAGS.publicTrackRecord ? [...PUBLIC_PAGES, PUBLIC_RECORD_PATH] : [...PUBLIC_PAGES];
    ok(JSON.stringify(locs) === JSON.stringify(want), `sitemap.xml lists exactly the public pages (got ${locs.join(', ')})`);
  }
  if (p === '/opengraph-image')
    ok(/^image\/png/.test(res.headers.get('content-type') ?? ''), `/opengraph-image is a PNG (got ${res.headers.get('content-type')})`);
}
for (const p of ['/welcomex', '/welcome/x', '/termsx', '/terms/x', '/how-it-works/x', '/robots.txt/x', '/opengraph-imagex']) {
  const res = await get(p);
  ok(loginRedirect(res), `near-miss ${p} is not public → redirect to /login (got ${describe(res)})`);
}
// P2. the password reset pages (SEC S-12): 200 signed out with the form, no dashboard; near misses stay gated.
for (const p of PASSWORD_RESET_PATHS) {
  const res = await get(p);
  const body = res.status === 200 ? await res.text() : '';
  ok(res.status === 200, `public GET ${p} → 200 (got ${describe(res)})`);
  ok(body.includes(p === '/reset-password' ? 'data-field="reset-request"' : 'data-field="reset-update"'), `${p} serves its form`);
  ok(!/data-zone="(rail|detail|search)"/.test(body), `public ${p} serves no dashboard markup`);
}
for (const p of ['/reset-passwordx', '/reset-password/x', '/reset-password/update/x', '/reset-password/updatex']) {
  const res = await get(p);
  ok(loginRedirect(res), `near-miss ${p} is not public → redirect to /login (got ${describe(res)})`);
}
{
  const res = await get('/');
  const loc = res.headers.get('location') || '';
  ok(isRedirect(res.status) && new URL(loc, BASE).pathname === SIGNED_OUT_HOME, `unauth GET / → redirect to ${SIGNED_OUT_HOME} (got ${describe(res)})`);
}
{
  const res = await get(PUBLIC_RECORD_PATH);
  if (FLAGS.publicTrackRecord) ok(res.status === 200, `flag on: unauth GET ${PUBLIC_RECORD_PATH} → 200 public view (got ${describe(res)})`);
  else ok(loginRedirect(res), `flag off: unauth GET ${PUBLIC_RECORD_PATH} → redirect to /login (got ${describe(res)})`);
}

// 1. the GATED pages: unauthenticated → redirect to /login?next=, leak no dashboard.
for (const p of [...new Set([PROTECTED, '/markets', '/markets?m=x', '/watchlist', '/alerts', '/edge/abc', '/calibration/123'])]) {
  const res = await get(p);
  ok(loginRedirect(res) && (res.headers.get('location') || '').includes('next='), `unauth GET ${p} → redirect to /login?next= (got ${describe(res)})`);
  // belt-and-braces: even if a body came back, it must NOT contain the dashboard shell
  const body = res.status < 300 ? await res.text() : '';
  ok(!/data-zone="(rail|detail|search)"/.test(body), `no dashboard markup leaked on the unauth ${p} response`);
}

// 2. a static-looking param on a dynamic route still passes through the middleware (plain redirect, no page shell).
{
  const res = await get('/edge/x.png');
  const body = await res.text();
  ok(loginRedirect(res) && !/NEXT_REDIRECT/.test(body), `unauth GET /edge/x.png → plain middleware redirect to /login (got ${describe(res)})`);
}

// 3. /api/market without a session or bearer → 401 JSON, never a login redirect.
{
  const res = await get('/api/market?id=__authgate_probe__');
  const body = await res.json().catch(() => null);
  ok(res.status === 401 && body?.error === 'unauthorized', `unauth /api/market → 401 {error:'unauthorized'} (got ${describe(res)})`);
  ok(res.headers.get('cache-control') === 'no-store', `/api/market 401 is no-store (got "${res.headers.get('cache-control')}")`);
  const wrong = await get('/api/market?id=__authgate_probe__', { authorization: 'Bearer not-the-right-one' });
  ok(wrong.status === 401, `/api/market with a wrong bearer → 401 (got ${describe(wrong)})`);
}

// 4. /api/market with the bearer is accepted (the probe id is malformed, so the handler answers 400 without computing).
{
  const res = await get('/api/market?id=__authgate_probe__', { authorization: `Bearer ${CRON_BEARER}` });
  ok(res.status !== 401 && !isRedirect(res.status), `bearer /api/market is accepted (got ${describe(res)})`);
}

// 5. near-miss paths are not exempt from the session gate, and session-only API routes (search, the CSV exports) are
//    gated too: an unauthenticated /api/ request gets 401 JSON from the middleware (PR 6.3), never a page or a redirect.
for (const p of [
  '/api/marketx',
  '/api/snapshots',
  '/api/backfills',
  '/api/scanner',
  '/api/search?q=trump',
  '/api/export/opportunities.csv',
  '/api/export/track-record.csv',
]) {
  const res = await get(p);
  const body = await res.json().catch(() => null);
  ok(
    res.status === 401 && body?.error === 'unauthorized' && res.headers.get('cache-control') === 'no-store',
    `unauth GET ${p} → 401 {error:'unauthorized'} no-store (got ${describe(res)})`,
  );
}

// 6. response headers.
{
  const res = await get('/login');
  const want = {
    'x-frame-options': 'DENY',
    'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  };
  for (const [k, v] of Object.entries(want)) ok(res.headers.get(k) === v, `/login ${k}: ${v} (got "${res.headers.get(k)}")`);
}

console.log(
  `\n${failures === 0 ? '✓ AUTH-GATE NEGATIVE PROOF PASSED — unauth is blocked on every probed route' : `✗ ${failures} check(s) FAILED — the gate leaks`}\n`,
);
process.exit(failures === 0 ? 0 : 1);
