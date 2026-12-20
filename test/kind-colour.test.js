// test/kind-colour.test.js — ruling R3 (PR 5.1; VX P1-4): green = guaranteed kind ONLY, amber = statistical kind ONLY.
//   1. CSS: every rule in app/ and components/ (.css files and inline <style> blocks in .tsx) that uses a kind token
//      (--g, --s, --g-wash, --s-wash, --g-ink, --s-ink) has a selector listed in test/kind-colour-allow.json.
//   2. Source: every line in app/ components/ lib/ that applies tone-g / tone-s / btn-g / btn-s is listed there too.
//   3. The allow-list is exact: an entry that matches nothing fails.
//   4. No `outline: none` / `outline: 0` anywhere (FE P1-5) and the global :focus-visible ring exists.
//   5. Rendered (gallery fixtures): confidence, lifecycle, stale, flickering, below-hurdle, dust, missing and the
//      resolution-risk note carry no kind or loss colour, and the retired coloured classes are gone from the markup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { splitTokenBlock } from '../lib/design-tokens.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const ALLOW = JSON.parse(read('test/kind-colour-allow.json'));

function files(dirs, re) {
  const out = [];
  const walk = (d) =>
    readdirSync(join(ROOT, d)).forEach((n) => {
      const p = join(d, n);
      if (statSync(join(ROOT, p)).isDirectory()) walk(p);
      else if (re.test(n) && !/\.d\.m?ts$/.test(n)) out.push(p);
    });
  dirs.forEach(walk);
  return out;
}

/** Every CSS text this app ships: .css files (token block removed) and the bodies of inline <style>{`…`}</style>. */
function cssSources() {
  const out = [];
  for (const f of files(['app', 'components'], /\.css$/)) {
    const src = read(f);
    out.push([f, f === 'app/globals.css' ? (({ before, after }) => before + after)(splitTokenBlock(src)) : src]);
  }
  for (const f of files(['app', 'components'], /\.tsx$/)) {
    for (const m of read(f).matchAll(/<style>\{`([\s\S]*?)`\}<\/style>/g)) out.push([f, m[1]]);
  }
  return out;
}

const KIND_TOKEN = /var\(--(?:g|s|g-wash|s-wash|g-ink|s-ink)\)/;

/** [file, selector, declarations] for every plain rule (rules nested in @media are found by the same scan). */
function rules() {
  const out = [];
  for (const [f, css] of cssSources()) {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of clean.matchAll(/([^{};]+)\{([^{}]*)\}/g)) out.push([f, m[1].trim().replace(/\s+/g, ' '), m[2]]);
  }
  return out;
}

test('splitTokenBlock exposes the CSS outside the token block', () => {
  const { after } = splitTokenBlock(read('app/globals.css'));
  assert.ok(after.length > 1000 && !after.includes('TOKENS:END'));
});

test('R3 CSS: a kind token appears only in a rule for a listed kind element', () => {
  const allowed = new Set(ALLOW.css.map((e) => e.selector));
  const bad = rules()
    .filter(([, , decl]) => KIND_TOKEN.test(decl))
    .filter(([, sel]) => !sel.split(',').every((s) => allowed.has(s.trim())))
    .map(([f, sel]) => `${f}: ${sel}`);
  assert.deepEqual(bad, [], 'a non-kind element uses --g / --s: make it neutral (StateChip / ConfidenceMeter) or, if it IS a kind element, list it');
});

const KIND_CLASS = /\b(?:tone-g|tone-s|btn-g|btn-s)\b/;

test('R3 source: tone-g / tone-s / btn-g / btn-s are applied only on listed kind elements', () => {
  const bad = [];
  for (const f of files(['app', 'components', 'lib'], /\.(?:tsx?|mjs)$/)) {
    read(f)
      .split('\n')
      .forEach((line, i) => {
        if (!KIND_CLASS.test(line) || /^\s*(?:\/\/|\*|\/\*)/.test(line)) return;
        if (!ALLOW.classes.some((e) => e.file === f && line.includes(e.match))) bad.push(`${f}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(bad, []);
});

test('the allow-list is exact: every entry still matches, and says which kind element it is', () => {
  const ruleSelectors = new Set(
    rules()
      .filter(([, , d]) => KIND_TOKEN.test(d))
      .flatMap(([, s]) => s.split(',').map((x) => x.trim())),
  );
  for (const e of ALLOW.css) {
    assert.ok(e.element?.length > 10, `${e.selector}: name the kind element`);
    assert.ok(ruleSelectors.has(e.selector), `${e.selector}: no longer uses a kind token; remove the entry`);
  }
  for (const e of ALLOW.classes) {
    assert.ok(e.element?.length > 10, `${e.file} ${e.match}: name the kind element`);
    assert.ok(read(e.file).includes(e.match), `${e.file}: "${e.match}" no longer present; remove the entry`);
  }
});

test('FE P1-5: no outline removal anywhere; one global :focus-visible ring (2px --focus, 2px offset)', () => {
  const bad = [];
  for (const [f, css] of cssSources()) if (/outline\s*:\s*(?:none|0)\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, ''))) bad.push(f);
  for (const f of files(['app', 'components'], /\.tsx$/)) if (/outline\s*:\s*['"]?(?:none|0)\b/.test(read(f))) bad.push(f);
  assert.deepEqual([...new Set(bad)], []);
  assert.match(read('app/globals.css'), /^:focus-visible \{ outline: 2px solid var\(--focus\); outline-offset: 2px; \}$/m);
});

test('retired coloured classes are gone from source (conf-*, coloured lifecycle, red stale, signal bar)', () => {
  const bad = [];
  for (const f of files(['app', 'components', 'lib'], /\.(?:tsx?|mjs|css)$/)) {
    const src = read(f).replace(/\.dot\.is-stale/g, ''); // the scan-status dot (neutral, R3) keeps its state name
    for (const re of [/\bconf-(?:high|med|low)\b/, /\bis-stale\b(?!-)/, /--sig-(?:rel|liq)/, /signalBarStyle/, /detail-stale-pill/, /\bopp-badge\b/]) {
      if (re.test(src)) bad.push(`${f}: ${re}`);
    }
  }
  assert.deepEqual(bad, []);
});

// ── rendered: the gallery views on fixtures ─────────────────────────────────
const GAL = 'app/(gallery)/dev/gallery';
const V = await import(`../${GAL}/_lib/views.tsx`);
const P = await import(`../${GAL}/_lib/primitives.tsx`);
const shell = (el) => createElement(V.AppShell, null, el);
const PAGES = {
  home: shell(createElement(V.OpportunitiesView, {})),
  all: shell(createElement(V.OpportunitiesView, { variant: 'all' })),
  drawer: shell(createElement(V.OpportunitiesView, { variant: 'drawer' })),
  signal: shell(createElement(V.OpportunitiesView, { variant: 'signal' })),
  binary: shell(createElement(V.MarketView, { shape: 'binary' })),
  survival: shell(createElement(V.MarketView, { shape: 'survival' })),
  categorical: shell(createElement(V.MarketView, { shape: 'categorical' })),
  touch: shell(createElement(V.MarketView, { shape: 'touch' })),
  timing: shell(createElement(V.MarketView, { shape: 'deadline-cdf' })),
  watchlist: shell(createElement(V.WatchlistView)),
  edge: shell(createElement(V.EdgeView)),
  record: shell(createElement(V.TrackRecordGalleryView)),
  primitives: shell(createElement(P.PrimitivesView)),
};
const HTML = Object.fromEntries(Object.entries(PAGES).map(([k, el]) => [k, renderToStaticMarkup(el)]));

test('rendered: neutral states never carry a kind or loss colour', () => {
  const NEUTRAL = [
    'stability',
    'below-hurdle',
    'dust',
    'missing',
    'untradable',
    'stale-pill',
    'lifecycle',
    'status',
    'confidence-meter',
    'reliability-tier',
    'liquidity-tier',
    'row-reliability',
  ];
  for (const [page, html] of Object.entries(HTML)) {
    for (const f of NEUTRAL) {
      for (const m of html.matchAll(new RegExp(`<[a-z]+ [^>]*data-field="${f}"[^>]*>`, 'g'))) {
        assert.doesNotMatch(m[0], /tone-[gsr]|btn-[gs]\b|kind-badge/, `${page}: ${f} is coloured: ${m[0]}`);
      }
    }
    assert.doesNotMatch(html, /\bconf-(?:high|med|low)\b|--sig-rel|class="[^"]*\bis-stale\b/, `${page}: a retired coloured class`);
  }
  // the risk note is a neutral chip + prose, both kinds
  assert.match(HTML.drawer, /class="dp-risk" data-field="risk-note"><span class="state-chip"/);
  assert.match(HTML.edge, /class="dp-risk" data-field="risk-note"><span class="state-chip"/);
});

test('rendered: confidence is a neutral meter with words ("Reliability: medium"), on every market view', () => {
  for (const page of ['binary', 'survival', 'categorical', 'touch', 'timing', 'watchlist']) {
    assert.match(HTML[page], /class="conf-meter"[^>]*data-field="reliability-tier"/, `${page}: reliability meter`);
    assert.match(HTML[page], /<span class="conf-meter-text">Reliability: (?:high|medium|low|not rated)<\/span>/, `${page}: words`);
    assert.match(HTML[page], /<span class="conf-meter-text">Liquidity: (?:high|medium|low|not rated)<\/span>/, `${page}: words`);
  }
});

test('rendered: kind colours sit only on kind elements in the home page markup', () => {
  for (const page of ['home', 'all', 'drawer', 'signal']) {
    for (const m of HTML[page].matchAll(/<([a-z]+) [^>]*class="([^"]*\b(?:tone-g|tone-s)\b[^"]*)"[^>]*>/g)) {
      const tag = m[0];
      const ok = /opp-value|opp-ext|data-kind-value|class="r num tone-[gs]"|class="num tone-g"|class="tone-s"/.test(tag);
      assert.ok(ok, `${page}: kind colour on a non-kind element: ${tag}`);
    }
  }
});
