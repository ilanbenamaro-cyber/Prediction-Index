// test/public-surface.test.js — PR 6.1 (ruling R1; audits PR P0-1, P0-2, P2-5, FE P1-12, VX P1-13), hermetically:
//   1. the public allow-list matches EXACT paths only (no prefix leaks), and the flag decides /track-record;
//   2. the middleware: static public paths skip the session, signed-out `/` → /welcome, the gate honours the list;
//   3. the public pages' import graph reaches no Supabase client, no session and no request data (static);
//   4. robots.txt and sitemap.xml list the public pages only; the share image is static and token-coloured;
//   5. the publicTrackRecord flag defaults to OFF;
//   6. the disclaimer footer is on every layout (app, record, public, auth, root 404) with the three statements;
//   7. /terms is marked as a draft pending legal review;
//   8. the public track record shows settled rows and aggregates only;
//   9. the /welcome snapshot is real stored data: both hashes re-compute, and it is labelled for what it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PUBLIC_PAGES, PUBLIC_STATIC_PATHS, SIGNED_OUT_HOME, isPublicPath, isPublicStaticPath, indexablePaths, robotsRules } from '../lib/public-paths.mjs';
import { FLAG_DEFAULTS, readFlags } from '../lib/flags.mjs';
import { buildCsp, buildStaticCsp } from '../lib/csp.mjs';
import { FOOTER_DISCLAIMERS, TERMS_DATE, TERMS_DRAFT_NOTE } from '../lib/legal-copy.mjs';
import { publicTrackRecordPage, publicStatusParam, PUBLIC_RECORD_STATUSES } from '../lib/record-format.mjs';
import { welcomeModel, recordHeadline, fillBlank } from '../lib/welcome-format.mjs';
import { canonicalJson } from '../core/edges/detect.js';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const html = (el) => renderToStaticMarkup(el);
const SNAP = JSON.parse(read('lib/welcome-snapshot.json'));

// ── 1. the allow-list ────────────────────────────────────────────────────────
test('public allow-list: exactly the R1 pages and metadata files', () => {
  assert.deepEqual([...PUBLIC_PAGES], ['/welcome', '/how-it-works', '/terms']);
  assert.deepEqual([...PUBLIC_STATIC_PATHS], ['/welcome', '/how-it-works', '/terms', '/robots.txt', '/sitemap.xml', '/opengraph-image']);
  assert.equal(SIGNED_OUT_HOME, '/welcome');
  for (const p of PUBLIC_STATIC_PATHS) assert.equal(isPublicPath(p), true, p);
});

test('public allow-list: exact matching, no prefix or traversal leaks', () => {
  const leaks = [
    '/welcomex',
    '/welcome/',
    '/welcome/x',
    '/Welcome',
    '/terms/',
    '/terms/x',
    '/terms/../',
    '/terms/..',
    '/terms/%2e%2e/',
    '/how-it-worksx',
    '/how-it-works/x',
    '/robots.txt/x',
    '/robots.txtx',
    '/sitemap.xml.gz',
    '/opengraph-imagex',
    '/opengraph-image/1',
    '/',
    '',
    '/markets',
    '/watchlist',
    '/edge/x',
    '/calibration/x',
    '/alerts',
    '/api/search',
    '/api/export/track-record.csv',
    '/track-record/x',
    '/track-recordx',
    null,
    undefined,
    42,
  ];
  for (const p of leaks) {
    assert.equal(isPublicPath(p, { publicTrackRecord: true }), false, String(p));
    assert.equal(isPublicStaticPath(p), false, String(p));
  }
});

test('/track-record is public only with the flag on (exact path)', () => {
  assert.equal(isPublicPath('/track-record'), false, 'default: gated');
  assert.equal(isPublicPath('/track-record', { publicTrackRecord: false }), false);
  assert.equal(isPublicPath('/track-record', { publicTrackRecord: 'on' }), false, 'only a real boolean true');
  assert.equal(isPublicPath('/track-record', { publicTrackRecord: true }), true);
  assert.equal(isPublicStaticPath('/track-record'), false, 'never static: it renders per request');
});

// ── 2. the middleware ────────────────────────────────────────────────────────
test('middleware: static public paths skip the session read; signed-out / → /welcome; the gate honours the list', () => {
  const mw = read('middleware.ts');
  const body = mw.slice(mw.indexOf('export async function middleware'));
  const staticAt = body.indexOf('if (isPublicStaticPath(request.nextUrl.pathname)) return publicStatic();');
  assert.ok(staticAt > 0, 'static public branch');
  assert.ok(staticAt < body.indexOf('createServerClient('), 'before any Supabase client is built');
  assert.match(mw, /if \(!user && pathname === '\/'\) return NextResponse\.redirect\(new URL\(SIGNED_OUT_HOME, request\.nextUrl\.origin\)\);/);
  assert.match(mw, /if \(!user && !isAuthRoute && !isNonSessionApi && !isPublicPath\(pathname, flags\)\) \{/);
  assert.match(mw, /import \{ flags \} from '@\/lib\/flags\.mjs';/);
  // the public static response carries the nonce-free report-only policy
  assert.match(mw, /response\.headers\.set\(CSP_REPORT_ONLY_HEADER, buildStaticCsp\(/);
  // the authgate gate asserts all three lists from the same module
  const gate = read('scripts/gates/verify-2c1-authgate.mjs');
  assert.match(gate, /import \{ PUBLIC_PAGES, PUBLIC_STATIC_PATHS, PUBLIC_RECORD_PATH, SIGNED_OUT_HOME \} from '\.\.\/\.\.\/lib\/public-paths\.mjs';/);
  assert.match(gate, /for \(const p of PUBLIC_STATIC_PATHS\)/);
  assert.match(gate, /'\/welcomex', '\/welcome\/x'/);
  assert.match(gate, /redirect to \/login\?next=/);
  assert.match(gate, /401 \{error:'unauthorized'\}/);
});

test('static CSP: same-origin and inline scripts, no nonce, no strict-dynamic; every other directive as the nonce policy', () => {
  const v = buildStaticCsp({ supabaseUrl: 'https://a.supabase.co' });
  const d = Object.fromEntries(v.split('; ').map((s) => [s.split(' ')[0], s.split(' ').slice(1)]));
  assert.deepEqual(d['script-src'], ["'self'", "'unsafe-inline'"]);
  assert.deepEqual(d['style-src-elem'], ["'self'", "'unsafe-inline'"]);
  assert.doesNotMatch(v, /nonce|strict-dynamic|unsafe-eval/);
  const n = Object.fromEntries(
    buildCsp({ nonce: 'abc=', supabaseUrl: 'https://a.supabase.co' })
      .split('; ')
      .map((s) => [s.split(' ')[0], s]),
  );
  for (const k of Object.keys(n))
    if (!['script-src', 'style-src-elem'].includes(k))
      assert.equal(
        v.split('; ').find((s) => s.startsWith(`${k} `)),
        n[k],
        k,
      );
  assert.match(buildStaticCsp({ dev: true }), /script-src 'self' 'unsafe-inline' 'unsafe-eval'/);
});

// ── 3. the import graph of the public pages ──────────────────────────────────
const EXTS = ['', '.tsx', '.ts', '.mjs', '.js', '/index.tsx', '/index.ts', '/index.mjs'];
function resolveImport(from, spec) {
  let base;
  if (spec.startsWith('@/')) base = join(ROOT, spec.slice(2));
  else if (spec.startsWith('.')) base = join(dirname(from), spec);
  else return null; // a package: recorded by name
  for (const e of EXTS) {
    const p = base + e;
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  throw new Error(`unresolved import ${spec} from ${relative(ROOT, from)}`);
}
/** Every file and package a module reaches through static imports. `stop` files are recorded but not followed. */
function graph(entry, stop = new Set()) {
  const files = new Set();
  const pkgs = new Set();
  const todo = [join(ROOT, entry)];
  while (todo.length) {
    const f = todo.pop();
    if (files.has(f)) continue;
    files.add(f);
    if (stop.has(relative(ROOT, f)) || f.endsWith('.json')) continue;
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[1] ?? m[2];
      const r = resolveImport(f, spec);
      if (r) todo.push(r);
      else pkgs.add(spec);
    }
  }
  return { files: [...files].map((f) => relative(ROOT, f)), pkgs: [...pkgs] };
}
const FORBIDDEN_FILES = /^lib\/(supabase\/|db\/|auth\/|record-read|opportunities-read|edge-read|calibration-read|cache\.mjs)/;
const FORBIDDEN_PKGS = /^(@supabase\/|next\/headers$|server-only$)/;

test('public pages: their import graph reaches no Supabase client, no session and no request data', () => {
  const entries = [
    'app/(public)/layout.tsx',
    'app/(public)/welcome/page.tsx',
    'app/(public)/how-it-works/page.tsx',
    'app/(public)/terms/page.tsx',
    'app/robots.ts',
    'app/sitemap.ts',
    'app/opengraph-image.tsx',
    'app/layout.tsx',
  ];
  // The ONE exception: the record headline on /welcome, rendered only under flags.publicTrackRecord (checked below)
  const stop = new Set(['components/public/RecordHeadline.tsx']);
  for (const e of entries) {
    const g = graph(e, stop);
    assert.ok(g.files.length >= 1);
    const badFiles = g.files.filter((f) => FORBIDDEN_FILES.test(f));
    const badPkgs = g.pkgs.filter((p) => FORBIDDEN_PKGS.test(p));
    assert.deepEqual(badFiles, [], `${e} reaches ${badFiles.join(', ')}`);
    assert.deepEqual(badPkgs, [], `${e} imports ${badPkgs.join(', ')}`);
    for (const f of g.files.filter((x) => /\.(tsx?|mjs)$/.test(x) && !stop.has(x))) {
      const src = read(f).replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(src, /\b(cookies|headers|draftMode)\(\)|searchParams|force-dynamic/, `${f} (reached from ${e}) reads request data`);
    }
  }
  const welcome = read('app/(public)/welcome/page.tsx');
  assert.match(welcome, /record=\{flags\.publicTrackRecord \? <RecordHeadline \/> : undefined\}/, 'the headline only with the flag on');
  assert.match(welcome, /export const revalidate = 300;/, 'ISR: the cached read revalidates, never per request');
  assert.match(read('components/public/RecordHeadline.tsx'), /readTrackRecordPage\(1, 'all', 'counted'\)/, 'through the 5-minute cached reader');
  // the moved pages are no longer in the gated group
  for (const p of ['app/(app)/how-it-works', 'app/(app)/track-record']) assert.equal(existsSync(join(ROOT, p)), false, p);
});

// ── 4. robots, sitemap, share image ──────────────────────────────────────────
test('robots.txt: allow the public pages and the share image, disallow the rest; sitemap: public pages only', () => {
  assert.deepEqual(robotsRules('https://x.test'), {
    rules: [{ userAgent: '*', allow: ['/welcome', '/how-it-works', '/terms', '/opengraph-image'], disallow: '/' }],
    sitemap: 'https://x.test/sitemap.xml',
  });
  assert.deepEqual(robotsRules('https://x.test', { publicTrackRecord: true }).rules[0].allow, [
    '/welcome',
    '/how-it-works',
    '/terms',
    '/track-record',
    '/opengraph-image',
  ]);
  assert.deepEqual(indexablePaths(), ['/welcome', '/how-it-works', '/terms']);
  assert.deepEqual(indexablePaths({ publicTrackRecord: true }), ['/welcome', '/how-it-works', '/terms', '/track-record']);
  assert.match(read('app/robots.ts'), /return robotsRules\(siteUrl\(\), flags\);/);
  assert.match(read('app/sitemap.ts'), /return indexablePaths\(flags\)\.map\(\(p\) => \(\{ url: `\$\{origin\}\$\{p\}` \}\)\);/);
});

test('share image: static, brand from lib/brand.mjs, colours from the token block, never a kind colour', () => {
  const og = read('app/opengraph-image.tsx');
  assert.match(og, /import \{ ImageResponse \} from 'next\/og';/);
  assert.match(og, /export const size = \{ width: 1200, height: 630 \};/);
  assert.match(og, /export const contentType = 'image\/png';/);
  assert.match(og, /import \{ NAME, TAGLINE \} from '@\/lib\/brand\.mjs';/);
  assert.doesNotMatch(og, /#[0-9a-fA-F]{3,8}\b/, 'no literal colour');
  assert.doesNotMatch(og, /c\('--(g|s|neg)(-[a-z]+)?'\)/, 'no kind or loss colour');
  assert.match(read('app/layout.tsx'), /metadataBase: new URL\(siteUrl\(\)\)/);
  assert.match(read('app/layout.tsx'), /twitter: \{ card: 'summary_large_image'/);
});

// ── 5. the flag ──────────────────────────────────────────────────────────────
test('flags.publicTrackRecord: committed default OFF; FLAG_PUBLIC_TRACK_RECORD turns it on; junk keeps it off', () => {
  assert.equal(FLAG_DEFAULTS.publicTrackRecord, false);
  assert.equal(readFlags({}).publicTrackRecord, false);
  assert.equal(readFlags({ FLAG_PUBLIC_TRACK_RECORD: 'on' }).publicTrackRecord, true);
  const warnings = [];
  assert.equal(readFlags({ FLAG_PUBLIC_TRACK_RECORD: 'maybe' }, (w) => warnings.push(w)).publicTrackRecord, false);
  assert.equal(warnings.length, 1);
  assert.match(read('.env.example'), /^FLAG_PUBLIC_TRACK_RECORD=$/m, 'blank in the example env');
});

// ── 6. the footer on every layout ────────────────────────────────────────────
const { SiteFooter } = await import('../components/public/SiteFooter.tsx');
const { PublicShell } = await import('../components/public/PublicShell.tsx');
const { AppFrame } = await import('../components/shell/AppFrame.tsx');

test('footer: the three statements, links to the terms and the method', () => {
  assert.equal(FOOTER_DISCLAIMERS.length, 3);
  assert.match(FOOTER_DISCLAIMERS[0], /^Not investment advice\./);
  assert.equal(FOOTER_DISCLAIMERS[1], '“Guaranteed” means guaranteed if every leg resolves as worded.');
  assert.match(FOOTER_DISCLAIMERS[2], /Polymarket is not available in the US and some other countries/);
  const out = html(createElement(SiteFooter));
  assert.match(out, /^<footer class="site-foot" data-field="site-footer">/);
  for (const l of FOOTER_DISCLAIMERS) assert.ok(out.includes(l.replace(/“|”/g, (q) => q)), l);
  assert.match(out, /href="\/terms"/);
  assert.match(out, /href="\/how-it-works"/);
});

test('footer on every layout: app frame, public shell, the record frame, the auth group, the root 404', () => {
  const frame = html(createElement(AppFrame, { userEmail: 'a@example.test', bell: null }, createElement('p', null, 'x')));
  const pub = html(createElement(PublicShell, null, createElement('p', null, 'x')));
  for (const [name, out] of [
    ['AppFrame', frame],
    ['PublicShell', pub],
  ]) {
    assert.equal((out.match(/data-field="site-footer"/g) ?? []).length, 1, `${name}: one footer`);
    assert.ok(out.indexOf('</main>') < out.indexOf('data-field="site-footer"'), `${name}: after the page`);
    assert.equal(out.indexOf('<a'), out.indexOf('<a class="skip-link"'), `${name}: the skip link is the first link`);
  }
  assert.doesNotMatch(pub, /data-field="topbar"|user-menu|search/, 'the public shell has no app chrome');
  const LAYOUT_USES = {
    'app/(app)/layout.tsx': /<AppFrame/,
    'app/(record)/layout.tsx': /<AppFrame[\s\S]*<PublicShell|<PublicShell[\s\S]*<AppFrame/,
    'app/(public)/layout.tsx': /<PublicShell/,
    'app/(auth)/layout.tsx': /<SiteFooter \/>/,
  };
  for (const [f, re] of Object.entries(LAYOUT_USES)) assert.match(read(f), re, f);
  assert.match(read('app/not-found.tsx'), /<SiteFooter \/>/);
  // every route-group layout is in the list above (the gallery is dev-only; the root layout wraps them all)
  const layouts = [];
  const walk = (d) =>
    readdirSync(join(ROOT, d)).forEach((n) => {
      const p = join(d, n);
      if (statSync(join(ROOT, p)).isDirectory()) walk(p);
      else if (n === 'layout.tsx') layouts.push(p);
    });
  walk('app');
  const shells = layouts.filter((p) => p !== 'app/layout.tsx' && !p.startsWith('app/(gallery)') && !/\/(login|signup|reset-password)\/layout\.tsx$/.test(p)); // nested in (auth), which renders it
  assert.deepEqual(shells.sort(), Object.keys(LAYOUT_USES).sort(), 'a new layout must render the footer');
});

// ── 7. terms ─────────────────────────────────────────────────────────────────
test('/terms: a visible draft note first, then the disclaimers, provenance and no warranty', async () => {
  const { TermsView } = await import('../components/public/Terms.tsx');
  const out = html(createElement(TermsView));
  assert.match(TERMS_DRAFT_NOTE, /^Draft pending legal review\./);
  const draft = out.indexOf('data-field="terms-draft"');
  assert.ok(draft > 0 && draft < out.indexOf('<h2'), 'the draft note comes before every section');
  assert.match(out, /role="note" data-field="terms-draft">Draft pending legal review\./);
  for (const s of [
    'not investment, financial, legal or tax advice',
    'guaranteed if every leg resolves as worded',
    'Polymarket is not available in the United States',
    'Polymarket&#x27;s public data services',
    'SHA-256',
    'without any warranty',
  ])
    assert.ok(out.includes(s), s);
  assert.match(read('app/(public)/terms/page.tsx'), /title: TITLES\.terms/);
});

// ── 8. the public track record ───────────────────────────────────────────────
test('public track record: open counts and hypothetical rows removed, links dropped, not-counted refused', () => {
  const row = { key: 'k', kind: 'edge', href: '/edge/abc', status: 'scored', sha: 'ab' };
  const page = {
    guaranteed: { open: 3, scored: 5, promisedMetOrWon: [5, 5] },
    statistical: { open: 7, scored: 2, promisedMetOrWon: [1, 2] },
    notCountedTotal: 9,
    notCountedLogged: 4,
    table: { kind: 'all', status: 'counted', total: 1, rows: [row], page: 1, pages: 1 },
  };
  const v = publicTrackRecordPage(page);
  assert.equal(v.public, true);
  assert.equal(v.guaranteed.open, null);
  assert.equal(v.statistical.open, null);
  assert.equal(v.guaranteed.scored, 5, 'aggregates kept');
  assert.equal(v.notCountedTotal, 0);
  assert.equal(v.notCountedLogged, 0);
  assert.equal(v.table.rows[0].href, null);
  assert.equal(row.href, '/edge/abc', 'the cached model is not mutated');
  assert.throws(() => publicTrackRecordPage({ ...page, table: { ...page.table, status: 'not-counted' } }), /members only/);
  assert.deepEqual([...PUBLIC_RECORD_STATUSES], ['counted', 'scored', 'void', 'excluded']);
  assert.equal(publicStatusParam('not-counted'), 'counted');
  assert.equal(publicStatusParam('void'), 'void');
  assert.equal(publicStatusParam('nope'), 'counted');
});

// ── 9. the welcome snapshot ──────────────────────────────────────────────────
test('welcome snapshot: stored data, both hashes re-compute, labelled as an example from its source', () => {
  const sha = (v) => createHash('sha256').update(canonicalJson(v)).digest('hex');
  assert.equal(sha(SNAP.edge.booksUsed), SNAP.edge.booksSha256, 'books hash (the scan recipe)');
  assert.equal(sha(SNAP.score.legs), SNAP.score.resolutionSha256, 'resolution hash (the scorer recipe)');
  assert.equal(SNAP.score.status, 'scored');
  assert.equal(SNAP.score.paid, SNAP.score.shares * SNAP.score.legs.filter((l) => l.won === true).length, 'paid = shares × winning legs');
  assert.ok(Math.abs(SNAP.score.paid - SNAP.score.cost - SNAP.score.fees - SNAP.score.pnl) < 1e-6, 'pnl = paid − cost − fees');
  const m = welcomeModel(SNAP);
  assert.match(m.edge.kindNote, /^Example: a real edge from our test database, scored after both legs settled on /);
  assert.equal(m.edge.counted, false);
  assert.match(m.edge.countedNote, /^Not counted in the track record/);
  assert.equal(m.edge.booksCanonical, canonicalJson(SNAP.edge.booksUsed));
  assert.deepEqual(
    m.edge.legs.map((l) => l.short),
    ['…by February 28, 2027?', '…by January 31, 2027?'],
  );
  assert.match(m.timing.asOfText, /^Dec 17, 2026, 23:26 UTC$/, 'the curve says when its prices were read');
  assert.equal(m.timing.title, 'Will QFEX launch a token by …?');
  assert.equal(fillBlank('a ___ b'), 'a … b');
  assert.deepEqual(recordHeadline({ guaranteed: { promisedMetOrWon: [4, 5] }, statistical: { scored: 3, verdict: { text: 'Too early to call (n = 3)' } } }), {
    guaranteed: '4 of 5 guaranteed edges paid at least what they promised.',
    statistical: '3 statistical signals settled. Too early to call (n = 3).',
  });
});

test('/welcome renders: promise, sign in, request access, the example with its hash check, both charts, access', async () => {
  const { WelcomeView } = await import('../components/public/Welcome.tsx');
  const out = html(createElement(WelcomeView, { m: welcomeModel(SNAP) }));
  assert.equal((out.match(/<h1 /g) ?? []).length, 1);
  assert.match(out, /<a href="\/login" class="btn btn-neutral" data-field="welcome-sign-in">Sign in<\/a>/);
  assert.match(out, /data-field="request-access">Request access<\/a>/);
  assert.match(out, /href="#access"/, 'no mailbox named yet: the button leads to the invite explanation');
  assert.match(out, /data-field="example-label">Example<\/span>/);
  assert.match(out, /class="hashverify"/, 'the books are re-hashed in the browser');
  assert.ok(out.includes(SNAP.score.resolutionSha256));
  assert.match(out, /data-field="spell-timeline"/);
  assert.match(out, /data-field="timing-curve"/);
  assert.match(out, /data-field="timing-as-of">Dec 17, 2026, 23:26 UTC</);
  assert.doesNotMatch(out, /data-field="welcome-record"/, 'no record headline unless the page passes one (flag on)');
  assert.match(out, /<a href="\/signup" class="btn btn-quiet" data-field="welcome-accept-invite">Accept an invite<\/a>/, 'invite-only: no open sign-up');
  for (const bad of ['NaN', 'undefined', '[object Object]']) assert.ok(!out.includes(bad), bad);
});

test('TERMS_DATE is a real calendar day that is not in the future (the day the draft was written)', () => {
  assert.match(TERMS_DATE, /^\d{4}-\d{2}-\d{2}$/);
  const t = Date.parse(`${TERMS_DATE}T00:00:00Z`);
  assert.ok(Number.isFinite(t), 'TERMS_DATE parses');
  assert.equal(new Date(t).toISOString().slice(0, 10), TERMS_DATE, 'TERMS_DATE is a real day (no 2026-02-30)');
  // compared with the UTC day: a date written later today anywhere on Earth is still at most one day ahead of UTC
  const todayUtc = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
  assert.ok(t <= todayUtc + 86_400_000, `TERMS_DATE ${TERMS_DATE} is in the future`);
  assert.equal(TERMS_DATE, '2026-12-19', 'the PR 6.1 draft was written on 2026-12-19; change this only with the text');
});
