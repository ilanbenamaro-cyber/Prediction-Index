// test/meta-and-states.test.js — PR 5.8 (FE P1-2, P1-9, P2-8; VX P1-16; PR P2-3), hermetically:
//   1. brand: every brand string comes from lib/brand.mjs (the product name is written nowhere else), siteUrl();
//   2. titles: every route has a distinct <title> under the root template, each page file sets its own key, and the
//      record-based titles (market, edge, calibration) use the stored title, never a slug turned into words;
//   3. icon + manifest: fields, and colours that are design tokens;
//   4. not-found: unknown paths reach app/(app)/not-found.tsx, which renders inside the app shell;
//   5. error boundaries: every app/(app)/**/error.tsx renders ErrorState and never the error's text;
//   6. loading: every (app) route has its own loading.tsx from lib/loading-views.mjs;
//   7. login/signup polish and the five-step method page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NAME, SHORT_NAME, TAGLINE, DESCRIPTION, TITLE_TEMPLATE, THEME, fullTitle, siteUrl } from '../lib/brand.mjs';
import { TITLES, ROUTE_TITLES, marketTitle, edgeTitle, calibrationTitle } from '../lib/page-titles.mjs';
import { LOADING_VIEWS } from '../lib/loading-views.mjs';
import { resolveTokens } from '../lib/design-tokens.mjs';
import { titleFromSlug } from '../lib/format-detail.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const html = (el) => renderToStaticMarkup(el);

function walk(dir, out = []) {
  for (const name of readdirSync(join(ROOT, dir))) {
    const p = join(dir, name);
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// ── 1. brand ────────────────────────────────────────────────────────────────
test('brand: the strings, the template and fullTitle()', () => {
  assert.equal(NAME, 'Prediction Index');
  assert.ok(SHORT_NAME.length <= 12, 'short_name fits a home screen');
  assert.ok(TAGLINE.length > 10 && DESCRIPTION.startsWith(TAGLINE));
  assert.equal(TITLE_TEMPLATE, `%s · ${NAME}`);
  assert.equal(fullTitle('Track record'), `Track record · ${NAME}`);
  assert.equal(fullTitle(''), NAME);
  assert.equal(fullTitle(undefined), NAME);
});

test('siteUrl(): the Vercel production host over https, else localhost; never a trailing slash', () => {
  assert.equal(siteUrl({}), 'http://localhost:3000');
  assert.equal(siteUrl({ VERCEL_PROJECT_PRODUCTION_URL: '' }), 'http://localhost:3000');
  assert.equal(siteUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'pi.example.com' }), 'https://pi.example.com');
  assert.equal(siteUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'https://pi.example.com/' }), 'https://pi.example.com');
  assert.equal(siteUrl({ VERCEL_PROJECT_PRODUCTION_URL: ' pi.example.com ' }), 'https://pi.example.com');
  assert.equal(siteUrl(undefined), siteUrl(process.env));
  assert.doesNotThrow(() => new URL(siteUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'pi.example.com' })));
});

// The display forms of the name. Lower-case 'prediction index' is a stored record value (asset.platform, written into
// records since the rebrand) and 'prediction-index' a User-Agent / schema id: data, not brand copy, so not matched.
const BRAND_LITERAL = /Prediction Index|PREDICTION INDEX/;
const BRAND_ALLOW = new Set(['lib/brand.mjs']);

test('brand strings live only in lib/brand.mjs (a rename is one file, O6)', () => {
  const files = [...walk('app'), ...walk('components'), ...walk('lib'), ...walk('core'), 'middleware.ts', 'next.config.mjs'].filter((p) =>
    /\.(tsx?|mjs|js|json|css|svg)$/.test(p),
  );
  assert.ok(files.length > 200, `scanned ${files.length} files`);
  const hits = [];
  for (const f of files) {
    if (BRAND_ALLOW.has(f)) continue;
    read(f)
      .split('\n')
      .forEach((line, i) => {
        if (BRAND_LITERAL.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(hits, [], 'write the product name through lib/brand.mjs (NAME)');
  for (const f of BRAND_ALLOW) assert.match(read(f), BRAND_LITERAL, `${f} still holds the name (the allow-list is exact)`);
});

// ── 2. titles ───────────────────────────────────────────────────────────────
test('titles: every route in the list has a distinct <title> under the root template', () => {
  const full = ROUTE_TITLES.map((r) => {
    assert.ok(TITLES[r.key], `${r.route}: TITLES.${r.key}`);
    return fullTitle(TITLES[r.key]);
  });
  assert.equal(new Set(full).size, full.length, `distinct: ${full.join(' | ')}`);
  assert.ok(!full.includes(NAME), 'no route falls back to the bare brand');
  const layout = read('app/layout.tsx');
  assert.match(layout, /title: \{ default: NAME, template: TITLE_TEMPLATE \}/, 'root template from lib/brand.mjs');
  assert.match(layout, /metadataBase: new URL\(siteUrl\(\)\)/);
});

test('titles: each route file sets its own key (static metadata or generateMetadata over the shared read)', () => {
  for (const r of ROUTE_TITLES) {
    const src = read(r.file);
    if (r.dynamic) {
      assert.match(src, /export async function generateMetadata\(/, `${r.file}: generateMetadata`);
      assert.match(src, new RegExp(`\\b${r.dynamic}\\(`), `${r.file}: uses ${r.dynamic}()`);
    } else if (/export async function generateMetadata\(/.test(src)) {
      assert.match(src, new RegExp(`return \\{ title: TITLES\\.${r.key} \\}`), `${r.file}: generateMetadata returns TITLES.${r.key}`);
    } else {
      assert.match(src, new RegExp(`export const metadata: Metadata = \\{ title: TITLES\\.${r.key}\\b`), `${r.file}: title TITLES.${r.key}`);
    }
  }
  // no page under app/(app) or app/(auth) is left without a title: listed, a redirect, or the 404 catch-all
  const pages = [...walk('app/(app)'), ...walk('app/(auth)')].filter((p) => p.endsWith('/page.tsx'));
  const listed = new Set(ROUTE_TITLES.map((r) => r.file));
  for (const p of pages) {
    const src = read(p);
    const ok =
      listed.has(p) ||
      listed.has(join(dirname(p), 'layout.tsx')) ||
      /^\s*redirect\('/m.test(src) ||
      /export const metadata: Metadata = \{ title: TITLES\.notFound \}/.test(src);
    assert.ok(ok, `${p}: sets a title (or redirects)`);
  }
});

test('titles: the dynamic pages read through one per-request memo (no second DB call or serve)', () => {
  const reads = read('lib/page-reads.ts');
  assert.match(reads, /export const readEdgeOnce = cache\(/);
  assert.match(reads, /export const readCalibrationMarketOnce = cache\(/);
  const edge = read('app/(app)/edge/[id]/page.tsx');
  assert.equal((edge.match(/readEdgeOnce\(id\)/g) ?? []).length, 2, 'edge: metadata and page share readEdgeOnce');
  assert.doesNotMatch(edge, /\breadEdge\(/);
  const cal = read('app/(app)/calibration/[marketId]/page.tsx');
  assert.equal((cal.match(/readCalibrationMarketOnce\(marketId\)/g) ?? []).length, 2);
  assert.doesNotMatch(cal, /\breadCalibrationMarket\(/);
  assert.match(read('lib/detail-deps.ts'), /const serveOnce = cache\(/, 'the market serve is memoized');
  assert.match(read('lib/detail-deps.ts'), /serve: serveOnce,/);
  assert.match(read('app/(app)/markets/page.tsx'), /DETAIL_DEPS\.serve\(m\)/, 'the market title reads the same serve DetailData renders');
});

test('titles from records: the stored title, never a slug in words', () => {
  const slug = 'fed-decision-in-december-2026';
  assert.equal(marketTitle({ asset: { name: 'Fed decision in December?' } }, slug), 'Fed decision in December?');
  for (const name of [slug, '', '   ', null, undefined, 'another-slug-shaped-name']) {
    const t = marketTitle({ asset: { name } }, slug);
    assert.equal(t, TITLES.market, `name ${JSON.stringify(name)}`);
    assert.notEqual(t, titleFromSlug(slug));
  }
  assert.equal(marketTitle(null, slug), TITLES.market);
  assert.equal(marketTitle({ asset: { name: '  Bitcoin   above $100k  ' } }, 'x'), 'Bitcoin above $100k');
  const long = 'A'.repeat(200);
  assert.ok(marketTitle({ asset: { name: long } }, 'x').length <= 90);

  assert.equal(edgeTitle({ eventTitle: 'SpaceX IPO by …?' }, 'abc123'), 'Edge: SpaceX IPO by …?');
  assert.equal(edgeTitle({}, 'abc123'), TITLES.edge);
  assert.equal(edgeTitle({ eventTitle: 'abc123' }, 'abc123'), TITLES.edge);
  assert.equal(edgeTitle({ eventTitle: 'spacex-ipo-by' }, 'abc123'), TITLES.edge);

  assert.equal(calibrationTitle({ market: { question: 'Will X happen?' }, eventTitle: 'X' }, '123'), 'Calibration: Will X happen?');
  assert.equal(calibrationTitle({ market: { question: null }, eventTitle: 'The X event' }, '123'), 'Calibration: The X event');
  assert.equal(calibrationTitle({ market: { question: '123' } }, '123'), TITLES.calibration);
  assert.equal(calibrationTitle(null, '123'), TITLES.calibration);
  // the same event's market tab, edge tab and calibration tab differ
  const tabs = [marketTitle({ asset: { name: 'X' } }, 's'), edgeTitle({ eventTitle: 'X' }, 'i'), calibrationTitle({ eventTitle: 'X', market: {} }, '1')];
  assert.equal(new Set(tabs).size, 3);
});

// ── 3. icon + manifest ──────────────────────────────────────────────────────
const TOKENS = Object.fromEntries(resolveTokens(read('app/globals.css')));

test('THEME is the --bg token (what the browser paints before CSS)', () => {
  assert.equal(THEME.background.toLowerCase(), TOKENS['--bg'].toLowerCase());
  assert.equal(THEME.theme.toLowerCase(), TOKENS['--bg'].toLowerCase());
  assert.match(read('app/layout.tsx'), /themeColor: THEME\.theme/);
});

test('app/icon.svg: a simple mark whose every colour is a design token (never a kind colour)', () => {
  const svg = read('app/icon.svg');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 32 32"/);
  const colours = [...svg.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0].toLowerCase());
  assert.ok(colours.length >= 2);
  const tokenValues = new Map(Object.entries(TOKENS).map(([k, v]) => [String(v).toLowerCase(), k]));
  for (const c of colours) {
    assert.ok(tokenValues.has(c), `${c} is a token value`);
    assert.ok(!['--g', '--s', '--neg'].includes(tokenValues.get(c)), `${c} is not a kind/loss colour`);
  }
  assert.doesNotMatch(svg, /<script|<text|href=/, 'no script, text or external reference');
});

test('app/manifest.ts: name, short name, standalone, token colours, the svg icon', async () => {
  const { default: manifest } = await import('../app/manifest.ts');
  const m = manifest();
  assert.equal(m.name, NAME);
  assert.equal(m.short_name, SHORT_NAME);
  assert.equal(m.description, DESCRIPTION);
  assert.equal(m.start_url, '/');
  assert.equal(m.display, 'standalone');
  assert.equal(m.background_color, TOKENS['--bg']);
  assert.equal(m.theme_color, TOKENS['--bg']);
  assert.deepEqual(m.icons, [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }]);
  assert.ok(existsSync(join(ROOT, 'app/icon.svg')), 'the icon it names exists');
  assert.doesNotMatch(read('app/manifest.ts'), /headers\(|cookies\(|searchParams|force-dynamic/, 'static: rendered once at build');
});

// ── 4. not-found ────────────────────────────────────────────────────────────
const V = await import('../app/(gallery)/dev/gallery/_lib/views.tsx');

test('unknown paths: a lowest-priority catch-all inside (app) calls notFound(), so /nope renders in the shell', async () => {
  const { default: Missing } = await import('../app/(app)/[...missing]/page.tsx');
  assert.throws(() => Missing(), /notFound\(\) called/);
  assert.ok(existsSync(join(ROOT, 'app/(app)/not-found.tsx')), 'the (app) segment has its own not-found (inside its layout)');
  assert.ok(existsSync(join(ROOT, 'app/not-found.tsx')), 'and the root keeps a branded one for paths outside (app)');
  const page = html(createElement(V.AppShell, null, createElement(V.NotFoundView)));
  assert.match(page, /class="topbar"/, 'inside the app shell');
  assert.match(page, /<main class="page" id="main"/);
  assert.match(page, /<h1 class="page-title" id="not-found-title">No market or opportunity at this link<\/h1>/);
  assert.match(page, /aria-label="Find a market"/, 'a search of its own');
  assert.match(page, /placeholder="search markets…"/, 'its ⌘K binding is off (the top bar keeps ⌘K)');
  assert.match(page, /<a href="\/" class="btn btn-neutral" data-field="not-found-home">Back to Opportunities<\/a>/);
  const root = html(createElement((await import('../app/not-found.tsx')).default));
  assert.match(root, /No market or opportunity at this link/);
  assert.doesNotMatch(root, /search-input/, 'no search without a session');
});

test('market page: a slug Polymarket does not know is "no market at this link", not a status code', () => {
  const src = read('components/zones/MarketDetailView.tsx');
  assert.match(src, /if \(status === 404\) \{[\s\S]{0,200}<NotFoundState title="Polymarket has no market at this link"/);
});

// ── 5. error boundaries ─────────────────────────────────────────────────────
const CANARY = 'db said: relation "secret_table" does not exist';

test('every app/(app) error.tsx is a client boundary on ErrorState that never prints the error text', async () => {
  const files = walk('app/(app)').filter((p) => p.endsWith('/error.tsx'));
  assert.ok(files.length >= 6, `found ${files.length}`);
  for (const f of files) {
    const src = read(f);
    assert.match(src, /^'use client';/, `${f}: client component (Next rule)`);
    assert.doesNotMatch(src, /\.message\b/, `${f}: never reads error.message`);
    const { default: Boundary } = await import(`../${f}`);
    const withDigest = new Error(CANARY);
    withDigest.digest = '2154038578';
    const a = html(createElement(Boundary, { error: withDigest, reset: () => {} }));
    assert.ok(!a.includes('secret_table') && !a.includes('relation'), `${f}: the error text is not on the page`);
    assert.match(a, /role="alert"/);
    assert.match(a, /data-field="error-ref">2154038578<\/code>/, `${f}: the digest is the reference`);
    assert.match(a, /<button type="button" class="btn btn-neutral" data-field="error-retry">Try again<\/button>/);
    const b = html(createElement(Boundary, { error: new Error(CANARY), reset: () => {} }));
    assert.ok(!b.includes('secret_table'));
    assert.doesNotMatch(b, /Reference/, `${f}: no digest, no reference line`);
  }
  assert.doesNotMatch(read('components/ui/SegmentError.tsx').replace(/^\s*\/\/.*$/gm, ''), /\.message\b/);
});

// ── 6. loading ──────────────────────────────────────────────────────────────
test('loading: every (app) route has its own loading.tsx reading lib/loading-views.mjs', async () => {
  const { PageSkeleton } = await import('../components/ui/PageSkeleton.tsx');
  for (const [key, v] of Object.entries(LOADING_VIEWS)) {
    assert.ok(existsSync(join(ROOT, v.file)), v.file);
    assert.match(read(v.file), new RegExp(`LOADING_VIEWS\\.${key}\\b`), `${v.file}: reads its own entry`);
    const out = html(createElement(PageSkeleton, v));
    assert.equal((out.match(/role="status"/g) ?? []).length, 1, `${key}: one status region`);
    assert.ok(out.includes(`<h1 class="page-title">${v.title}</h1>`), `${key}: the page's title`);
    assert.ok(out.includes(v.label), `${key}: names the wait`);
  }
  // a page directory without its own loading.tsx would flash the home skeleton (Next uses the nearest boundary)
  const pageDirs = walk('app/(app)')
    .filter((p) => p.endsWith('/page.tsx'))
    .map((p) => dirname(p))
    .filter((d) => !/redirect\('/.test(read(join(d, 'page.tsx'))));
  for (const d of pageDirs) assert.ok(existsSync(join(ROOT, d, 'loading.tsx')), `${d}/loading.tsx`);
});

// ── 7. login, signup, method page ───────────────────────────────────────────
test('login and sign-up: brand h1, the one-liner, a link to How it works, alert errors', () => {
  for (const [view, file] of [
    [V.LoginView, 'app/(auth)/login/page.tsx'],
    [V.SignupView, 'app/(auth)/signup/page.tsx'],
  ]) {
    const out = html(createElement(view));
    assert.match(out, new RegExp(`<h1 class="login-brand"><span class="topbar-mark" aria-hidden="true"></span>${NAME}</h1>`), file);
    assert.ok(out.includes(`${TAGLINE}.`), `${file}: the one-liner`);
    assert.match(out, /href="\/how-it-works"/, `${file}: How it works`);
    assert.doesNotMatch(out, /\/welcome/, `${file}: /welcome is not built yet`);
    const src = read(file);
    assert.match(src, /className="login-err" role="alert"/, `${file}: errors are announced`);
    assert.doesNotMatch(src, /outline:\s*(none|0)/, `${file}: focus stays visible`);
  }
});

test('how it works: five steps in order (proof → price → edge → record → verify), one labelled diagram each', () => {
  const out = html(createElement(V.HowItWorksView));
  const ids = [...out.matchAll(/<section class="how-card how-step" id="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['proof', 'price', 'edge', 'record', 'verify']);
  const sections = out.split('<section class="how-card how-step"').slice(1);
  for (const s of sections) {
    assert.equal((s.match(/<figure class="how-fig"/g) ?? []).length, 1, 'one diagram per step');
    assert.match(s, /<svg viewBox="0 0 320 \d+" role="img" aria-label="[^"]{40,}"/, 'one labelled image');
    assert.match(s, /<figcaption>[^<]{30,}/, 'a visible caption');
  }
  // the Phase 4 paragraphs are still there, word for word
  assert.match(out, /taker rebates are not counted \(conservative\)/);
  assert.match(out, /data-field="calibration-v2"/);
  assert.match(out, /id="timing"/);
  assert.match(out, /Too early to call/);
  // the track record's "How scoring works" disclosure links to this step (PR 5.7 × 5.8)
  assert.match(read('components/record/TrackRecord.tsx'), /<Link href="\/how-it-works#record" data-field="how-scoring-method-link">/);
  // diagrams: tokens only (no literal colour) and nothing under 12 user units
  const diag = read('components/how/HowDiagrams.tsx');
  assert.doesNotMatch(diag, /#[0-9a-fA-F]{3,8}\b|fill="(?!none)|stroke="|fontSize|font-size/);
  assert.doesNotMatch(read('app/globals.css').match(/\.hf-[\s\S]*?\.hf-arrow[^}]*\}/)[0], /var\(--(g|s|neg)\b/, 'never a kind colour in a diagram');
});

test('relative paths in this file resolve', () => {
  for (const r of ROUTE_TITLES) assert.ok(existsSync(join(ROOT, r.file)), relative(ROOT, join(ROOT, r.file)));
});
