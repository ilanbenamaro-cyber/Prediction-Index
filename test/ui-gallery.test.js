// test/ui-gallery.test.js — the UI gallery (/dev/gallery, PR 5.0), hermetically:
//   1. the flag: lib/ui-gallery.mjs (exact 'on', exact prefix), the gallery's requireGallery() 404s with the flag off and
//      passes with it on (both branches), the layout and EVERY gallery page call it first, and middleware lets the
//      gallery past the session gate only through galleryBypassesGate (flag on + gallery path);
//   2. every view renders from fixtures (scripts/dev/tsx-hooks.mjs + react-dom/server; no DB, no network) with no
//      "NaN"/"undefined"/"[object Object]"/"Infinity";
//   3. the registry covers every file in components/, and each component's marker appears in every route it names;
//   4. the stored market records (test/fixtures/gallery/market-records.json) still validate and route to their view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { galleryEnabled, isGalleryPath, galleryBypassesGate, GALLERY_BASE } from '../lib/ui-gallery.mjs';
import { validateRecord } from '../core/validate.js';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const GAL = 'app/(gallery)/dev/gallery';
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const { requireGallery } = await import(`../${GAL}/_lib/guard.ts`);
const V = await import(`../${GAL}/_lib/views.tsx`);
const { ROUTES, COMPONENTS, FEATURES, SHAPES } = await import(`../${GAL}/_lib/registry.ts`);
const P = await import(`../${GAL}/_lib/primitives.tsx`);
const A = await import(`../${GAL}/_lib/alerts-view.tsx`);
const { MARKET_SHAPES, marketRecord } = await import('./fixtures/gallery/index.mjs');

test('flag: only the exact string "on" enables the gallery', () => {
  assert.equal(galleryEnabled({ UI_GALLERY: 'on' }), true);
  for (const v of [undefined, '', 'off', 'ON', 'true', '1', ' on']) assert.equal(galleryEnabled({ UI_GALLERY: v }), false, String(v));
});

test('path: /dev/gallery and its sub-paths only (exact prefix)', () => {
  assert.equal(GALLERY_BASE, '/dev/gallery');
  for (const p of ['/dev/gallery', '/dev/gallery/', '/dev/gallery/market/binary']) assert.equal(isGalleryPath(p), true, p);
  for (const p of ['/dev/galleryx', '/dev/gallery-old', '/dev', '/', '/watchlist', '/x/dev/gallery', '/dev/Gallery']) assert.equal(isGalleryPath(p), false, p);
});

test('middleware exemption: gallery path AND flag on; anything else takes the session gate', () => {
  assert.equal(galleryBypassesGate('/dev/gallery', { UI_GALLERY: 'on' }), true);
  assert.equal(galleryBypassesGate('/dev/gallery/login', { UI_GALLERY: 'on' }), true);
  assert.equal(galleryBypassesGate('/dev/gallery', {}), false);
  assert.equal(galleryBypassesGate('/dev/gallery', { UI_GALLERY: 'off' }), false);
  assert.equal(galleryBypassesGate('/watchlist', { UI_GALLERY: 'on' }), false);
  assert.equal(galleryBypassesGate('/dev/galleryx', { UI_GALLERY: 'on' }), false);
  const mw = read('middleware.ts');
  assert.match(mw, /import \{ galleryBypassesGate \} from '@\/lib\/ui-gallery\.mjs';/);
  // the exemption is the first statement and returns before the Supabase client exists (with the PR 5.9 report-only
  // CSP, so the gallery walk counts CSP reports); no other gallery mention
  assert.match(
    mw,
    /export async function middleware\(request: NextRequest\) \{\n {2}\/\/[^\n]*\n {2}if \(galleryBypassesGate\(request\.nextUrl\.pathname\)\) return nextWithCsp\(request, cspFor\(request\)\);\n/,
  );
  assert.equal(mw.match(/galleryBypassesGate\(/g).length, 1);
  const code = mw.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /dev\/gallery|UI_GALLERY/, 'the rule lives in lib/ui-gallery.mjs only');
});

test('requireGallery: notFound() with the flag off, nothing with it on (both branches)', () => {
  for (const env of [{}, { UI_GALLERY: 'off' }, { UI_GALLERY: '' }, { UI_GALLERY: 'yes' }]) {
    assert.throws(() => requireGallery(env), /notFound\(\) called/, JSON.stringify(env));
  }
  assert.doesNotThrow(() => requireGallery({ UI_GALLERY: 'on' }));
  const saved = process.env.UI_GALLERY;
  try {
    delete process.env.UI_GALLERY;
    assert.throws(() => requireGallery(), /notFound\(\) called/, 'defaults to process.env: unset → 404');
    process.env.UI_GALLERY = 'on';
    assert.doesNotThrow(() => requireGallery());
  } finally {
    if (saved === undefined) delete process.env.UI_GALLERY;
    else process.env.UI_GALLERY = saved;
  }
});

function galleryPages(dir = GAL, out = []) {
  for (const name of readdirSync(join(ROOT, dir))) {
    const p = join(dir, name);
    if (statSync(join(ROOT, p)).isDirectory()) galleryPages(p, out);
    else if (name === 'page.tsx' || name === 'layout.tsx') out.push(p);
  }
  return out;
}

test('the layout and every gallery page call requireGallery() first, and are dynamic (flag read per request)', () => {
  const files = galleryPages();
  assert.ok(files.length >= ROUTES.length - SHAPES.length + 2, `found ${files.length} page/layout files`);
  for (const f of files) {
    const src = read(f);
    const body = src.match(/export default (?:async )?function \w+\([^)]*\)[^{]*\{\n([^\n]*)\n/);
    assert.ok(body, `${f}: default export`);
    assert.equal(body[1].trim(), 'requireGallery();', `${f}: requireGallery() is the first statement`);
    assert.match(src, /export const dynamic = 'force-dynamic';/, `${f}: force-dynamic`);
  }
  // every route in the registry has a page file
  for (const r of ROUTES) {
    const p = r.path.startsWith('market/') ? `${GAL}/market/[shape]/page.tsx` : join(GAL, r.path, 'page.tsx');
    assert.ok(existsSync(join(ROOT, p)), `${r.path || '(index)'} → ${p}`);
  }
  assert.deepEqual([...SHAPES], [...MARKET_SHAPES], 'registry shapes = fixture shapes');
});

test('env files: UI_GALLERY is blank in .env.example (on only in your own .env.local)', () => {
  assert.match(read('.env.example'), /^UI_GALLERY=$/m);
});

// ── views ───────────────────────────────────────────────────────────────────
function viewFor(path) {
  const shell = (el) => createElement(V.AppShell, null, el);
  if (path.startsWith('market/')) return shell(createElement(V.MarketView, { shape: path.slice('market/'.length) }));
  if (path.startsWith('opportunities/')) return shell(createElement(V.OpportunitiesView, { variant: path.slice('opportunities/'.length) }));
  if (path === 'alerts' || path.startsWith('alerts/')) return shell(createElement(A.AlertsGalleryView, { variant: path.slice('alerts/'.length) }));
  const map = {
    '': V.IndexView,
    tokens: V.TokensView,
    components: V.ComponentsView,
    primitives: P.PrimitivesView,
    charts: V.ChartsView,
    opportunities: V.OpportunitiesView,
    markets: V.MarketsLandingView,
    watchlist: V.WatchlistView,
    'watchlist/org': V.WatchlistOrgView,
    edge: V.EdgeView,
    calibration: V.CalibrationView,
    'track-record': V.TrackRecordGalleryView,
    'how-it-works': V.HowItWorksView,
    welcome: V.WelcomeGalleryView,
    terms: V.TermsGalleryView,
    'track-record/public': V.PublicTrackRecordGalleryView,
    'not-found': V.NotFoundView,
    loading: V.LoadingView,
    error: V.ErrorBoundaryView,
    login: V.LoginView,
    signup: V.SignupView,
    'reset-password': V.ResetRequestView,
    'reset-password/update': V.ResetUpdateView,
  };
  const r = ROUTES.find((x) => x.path === path);
  assert.ok(map[path], `a view for ${path}`);
  return r.shell ? shell(createElement(map[path])) : createElement(map[path]);
}

const HTML = {};
const BAD = ['NaN', 'undefined', 'Infinity', '[object Object]'];

test('every gallery view renders from fixtures, cleanly', () => {
  for (const r of ROUTES) {
    const html = renderToStaticMarkup(viewFor(r.path));
    HTML[r.path] = html;
    assert.ok(html.length > 400, `${r.path || '(index)'} rendered something`);
    for (const bad of BAD) {
      const i = html.indexOf(bad);
      assert.ok(i < 0, `${r.path}: markup contains "${bad}": …${html.slice(Math.max(0, i - 120), i + 60)}`);
    }
    if (r.shell) assert.match(html, /class="topbar"/, `${r.path}: inside the app shell`);
    if (r.shell) assert.ok(html.indexOf('data-field="skip-link"') < html.indexOf('class="topbar"'), `${r.path}: the skip link comes before the top bar`);
  }
  assert.match(HTML.opportunities, /data-field="headline">Best: /, 'the home has a headline edge');
  assert.match(HTML['opportunities/drawer'], /data-field="drawer"/, 'the drawer is open');
  assert.doesNotMatch(HTML.tokens, /FAIL /, 'the tokens page shows no failing floor');
});

test('registry: every component file is listed once; each marker renders in every route it names', () => {
  const files = [];
  const walk = (d) =>
    readdirSync(join(ROOT, d)).forEach((n) => {
      const p = join(d, n);
      if (statSync(join(ROOT, p)).isDirectory()) walk(p);
      else if (n.endsWith('.tsx')) files.push(p);
    });
  walk('components');
  const listed = COMPONENTS.map((c) => c.file);
  assert.deepEqual([...listed].sort(), [...files].sort(), 'components/*.tsx ↔ registry');
  assert.equal(new Set(listed).size, listed.length, 'no duplicates');
  const paths = new Set(ROUTES.map((r) => r.path));
  for (const c of COMPONENTS) {
    for (const p of c.routes) assert.ok(paths.has(p), `${c.file}: unknown route ${p}`);
    if (c.unchecked) {
      assert.ok(c.unchecked.length > 40, `${c.file}: say why it has no marker`);
      continue;
    }
    assert.ok(c.routes.length > 0 && c.marker, `${c.file}: routes and a marker`);
    for (const p of c.routes) assert.ok(HTML[p]?.includes(c.marker), `${c.file}: marker ${c.marker} missing from ${p || '(index)'}`);
  }
});

test('Phase 4 UI pieces: each renders, from fixtures, on every gallery page named for it', () => {
  const paths = new Set(ROUTES.map((r) => r.path));
  assert.ok(FEATURES.length >= 10);
  for (const f of FEATURES) {
    assert.ok(f.routes.length > 0, `${f.name}: a route`);
    for (const p of f.routes) {
      assert.ok(paths.has(p), `${f.name}: unknown route ${p}`);
      assert.ok(HTML[p]?.includes(f.marker), `${f.name}: ${f.marker} missing from ${p}`);
    }
  }
  assert.match(HTML['opportunities/signal'], /data-field="drawer"/, 'the statistical drawer is open');
});

test('stored market records: one per shape, each validates and routes to its view', () => {
  const KIND = {
    binary: 'binary',
    survival: undefined,
    bucket: undefined,
    'bucket-guarded': undefined,
    touch: 'directional_touch',
    categorical: 'categorical',
    'deadline-cdf': 'deadline_cdf',
  };
  for (const s of MARKET_SHAPES) {
    const rec = marketRecord(s);
    assert.ok(rec, `${s}: stored`);
    assert.equal(rec.snapshot.derived.kind, KIND[s], `${s}: derived.kind`);
    // touch is built by core's builder from a minimal input with no raw_inputs (as in the detail-view smoke test), so
    // it is not a full record; every record computed from a captured live fixture (and binary) must validate
    if (s !== 'touch') assert.equal(validateRecord(rec), true, `${s}: validates`);
  }
  assert.equal(marketRecord('nope'), null);
});

test('PR 5.1: every components/ui file has a checked gallery entry (a marker, never "unchecked") on the primitives or shell pages', () => {
  const ui = readdirSync(join(ROOT, 'components/ui'))
    .filter((n) => n.endsWith('.tsx'))
    .map((n) => `components/ui/${n}`);
  assert.ok(ui.length >= 22, `found ${ui.length} components/ui files`);
  for (const f of ui) {
    const c = COMPONENTS.find((x) => x.file === f);
    assert.ok(c, `${f}: a registry entry`);
    assert.ok(!c.unchecked && c.marker, `${f}: a checked marker`);
    assert.ok(c.routes.includes('primitives') || c.routes.includes('components'), `${f}: shown on the primitives (or components) page`);
  }
});

test('VX P1-14: no gamma "___" title blank renders on the home, drawer, edge, calibration or watchlist pages', () => {
  const pages = [
    'opportunities',
    'opportunities/all',
    'opportunities/drawer',
    'opportunities/signal',
    'opportunities/volume',
    'edge',
    'calibration',
    'watchlist',
    'watchlist/org',
    'markets',
  ];
  for (const p of pages) {
    assert.ok(HTML[p], `${p} rendered`);
    const text = HTML[p].replace(/<[^>]+>/g, ' '); // visible text only (row ids escape spaces to "_")
    const i = text.indexOf('___');
    assert.ok(i < 0, `${p}: "___" in …${text.slice(Math.max(0, i - 80), i + 40)}`);
  }
});
