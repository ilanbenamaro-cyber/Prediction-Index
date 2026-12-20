// test/a11y-sweep.test.js — PR 5.9: the search combobox's key logic (lib/combobox.mjs) and markup, the shortcuts
// legend as a native <dialog>, the report-only CSP builder (lib/csp.mjs) and its wiring in middleware.ts, and axe-core
// kept a dev-only dependency. Tables have their own check (test/a11y-tables.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { COMBO_CLOSED, comboReduce, comboKey, optionId } from '../lib/combobox.mjs';
import { searchCountText } from '../lib/search-format.mjs';
import { CSP_REPORT_ONLY_HEADER, NONCE_HEADER, buildCsp, cspApplies, makeNonce, supabaseOrigins } from '../lib/csp.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// ── combobox ────────────────────────────────────────────────────────────────
const withResults = (n) => comboReduce(comboReduce(COMBO_CLOSED, { type: 'input' }), { type: 'results', count: n });

test('combobox: results open on the first option; none when empty', () => {
  assert.deepEqual(withResults(3), { open: true, active: 0, count: 3 });
  assert.deepEqual(withResults(0), { open: true, active: -1, count: 0 });
  assert.deepEqual(comboReduce(withResults(3), { type: 'close' }), COMBO_CLOSED);
  assert.equal(comboReduce(withResults(3), { type: 'hover', index: 2 }).active, 2);
  const s = withResults(3);
  assert.equal(comboReduce(s, { type: 'hover', index: 3 }), s, 'out of range hover is ignored');
  assert.equal(comboReduce(s, { type: 'open' }), s, 'open when open is a no-op (same object)');
});

test('combobox: ArrowDown / ArrowUp move and stop at the ends; both prevent the caret jump', () => {
  let s = withResults(3);
  const steps = [];
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp']) {
    const r = comboKey(s, k);
    assert.equal(r.preventDefault, true, k);
    assert.equal(r.effect, 'none', k);
    s = r.state;
    steps.push(s.active);
  }
  assert.deepEqual(steps, [1, 2, 2, 1, 0, 0]);
});

test('combobox: arrows open a closed popup (Down on the first option, Up on the last)', () => {
  const closedWith3 = { open: false, active: -1, count: 3 };
  assert.deepEqual(comboKey(closedWith3, 'ArrowDown').state, { open: true, active: 0, count: 3 });
  assert.deepEqual(comboKey(closedWith3, 'ArrowUp').state, { open: true, active: 2, count: 3 });
  assert.deepEqual(comboKey(COMBO_CLOSED, 'ArrowDown').state, { open: true, active: -1, count: 0 });
  assert.equal(comboKey({ open: true, active: -1, count: 0 }, 'ArrowUp').state.active, -1);
});

test('combobox: Enter selects the active option only when open', () => {
  const s = comboKey(withResults(3), 'ArrowDown').state;
  assert.deepEqual(comboKey(s, 'Enter'), { state: COMBO_CLOSED, effect: 'select', index: 1, preventDefault: true });
  const none = comboKey(withResults(0), 'Enter');
  assert.equal(none.effect, 'none');
  assert.equal(none.preventDefault, true);
  assert.equal(comboKey({ open: false, active: 1, count: 3 }, 'Enter').effect, 'none');
});

test('combobox: Escape closes, then clears; Tab closes without stopping focus', () => {
  assert.deepEqual(comboKey(withResults(2), 'Escape'), { state: COMBO_CLOSED, effect: 'close', index: -1, preventDefault: true });
  assert.equal(comboKey(COMBO_CLOSED, 'Escape').effect, 'clear');
  const tab = comboKey(withResults(2), 'Tab');
  assert.equal(tab.effect, 'close');
  assert.equal(tab.preventDefault, false);
  assert.equal(comboKey(COMBO_CLOSED, 'Tab').effect, 'none');
  for (const k of ['a', 'Home', 'End', ' ']) assert.deepEqual(comboKey(withResults(2), k).effect, 'none', k);
});

test('combobox: option ids and the live count', () => {
  assert.equal(optionId('lb', 0), 'lb-opt-0');
  assert.equal(optionId('lb', -1), undefined);
  assert.equal(searchCountText(0), '');
  assert.match(searchCountText(1), /^1 market found\./);
  assert.match(searchCountText(8), /^8 markets found\. Use the up and down arrows/);
});

test('MarketSearch markup: an ARIA 1.2 combobox (collapsed, controls its listbox, polite status), no option buttons', async () => {
  const { MarketSearch } = await import('../components/zones/MarketSearch.tsx');
  const html = renderToStaticMarkup(h(MarketSearch));
  assert.match(html, /<input[^>]*role="combobox"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-autocomplete="list"/);
  const controls = html.match(/aria-controls="([^"]+)"/);
  assert.ok(controls && controls[1].endsWith('-lb'), 'aria-controls names the listbox id');
  assert.doesNotMatch(html, /aria-activedescendant=/, 'nothing active while closed');
  assert.match(html, /role="status" aria-live="polite" data-field="search-status"/);
  assert.match(html, /aria-label="Search markets"/);
  const src = read('components/zones/MarketSearch.tsx');
  assert.doesNotMatch(src, /<button[^>]*role="option"/, 'options are role=option elements, not buttons');
  assert.match(src, /role="listbox"/);
  assert.match(src, /aria-activedescendant=\{optionId\(listboxId, active\)\}/);
  assert.match(src, /comboKey\(combo, e\.key\)/, 'keys go through the pure reducer');
});

// ── shortcuts dialog ────────────────────────────────────────────────────────
test('shortcuts legend: a native <dialog> (showModal) with a heading name and a Close button', async () => {
  const { KeyboardShortcuts } = await import('../components/zones/KeyboardShortcuts.tsx');
  const html = renderToStaticMarkup(h(KeyboardShortcuts));
  const dlg = html.match(/<dialog([^>]*)>/);
  assert.ok(dlg, 'renders a <dialog>');
  assert.doesNotMatch(dlg[1], /\sopen[\s=>]/, 'closed until ? is pressed');
  assert.doesNotMatch(html, /role="dialog"/, 'no ARIA div dialog');
  const labelled = dlg[1].match(/aria-labelledby="([^"]+)"/);
  assert.ok(labelled, 'named by its heading');
  assert.match(html, new RegExp(`<h2 class="kbd-legend-head label" id="${labelled[1]}">Keyboard shortcuts</h2>`));
  assert.match(html, /<button type="button" class="kbd-legend-close" data-field="kbd-close">Close<\/button>/, 'no autofocus attribute in the server HTML');
  assert.match(html, /<input type="checkbox"[^>]*data-field="kbd-toggle"/);
  const src = read('components/zones/KeyboardShortcuts.tsx');
  assert.match(src, /\.showModal\(\)/);
  assert.match(src, /onClose=\{\(\) => setLegend\(false\)\}/, 'Esc (cancel → close) keeps the state in step');
  assert.match(read('app/globals.css'), /\.kbd-legend::backdrop \{/);
});

// ── CSP ─────────────────────────────────────────────────────────────────────
test('CSP: a fresh 128-bit base64 nonce per call', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const n = makeNonce();
    assert.match(n, /^[A-Za-z0-9+/]{22}==$/);
    seen.add(n);
  }
  assert.equal(seen.size, 200);
  assert.equal(
    makeNonce((a) => a.fill(0)),
    'AAAAAAAAAAAAAAAAAAAAAA==',
  );
});

test('CSP: report-only header name, nonce on scripts and style elements, no ignored-in-report-only directives', () => {
  assert.equal(CSP_REPORT_ONLY_HEADER, 'Content-Security-Policy-Report-Only');
  assert.equal(NONCE_HEADER, 'x-nonce');
  const v = buildCsp({ nonce: 'abc123==', supabaseUrl: 'https://dxoyxjxc.supabase.co' });
  const d = Object.fromEntries(
    v.split('; ').map((s) => {
      const [k, ...r] = s.split(' ');
      return [k, r];
    }),
  );
  assert.deepEqual(d['default-src'], ["'self'"]);
  assert.deepEqual(d['script-src'], ["'self'", "'nonce-abc123=='", "'strict-dynamic'"]);
  assert.deepEqual(d['style-src-elem'], ["'self'", "'nonce-abc123=='"]);
  assert.deepEqual(d['style-src-attr'], ["'unsafe-inline'"]);
  assert.deepEqual(d['connect-src'], ["'self'", 'https://dxoyxjxc.supabase.co', 'wss://dxoyxjxc.supabase.co']);
  for (const k of ['object-src', 'frame-src']) assert.deepEqual(d[k], ["'none'"], k);
  for (const k of ['base-uri', 'form-action', 'font-src', 'manifest-src']) assert.deepEqual(d[k], ["'self'"], k);
  assert.ok(!('frame-ancestors' in d), 'ignored (with a console warning) in report-only; enforced in next.config.mjs');
  assert.ok(!('upgrade-insecure-requests' in d), 'ignored (with a console warning) in report-only');
  assert.doesNotMatch(v, /unsafe-eval/, 'production policy has no eval');
  assert.match(buildCsp({ nonce: 'x', dev: true }), /script-src 'self' 'nonce-x' 'strict-dynamic' 'unsafe-eval'/);
  assert.doesNotMatch(buildCsp({ nonce: 'x' }), /script-src[^;]*unsafe-inline/, 'scripts never get unsafe-inline');
  assert.throws(() => buildCsp({ nonce: "x' 'unsafe-inline" }), /base64/);
  assert.throws(() => buildCsp({ nonce: '' }), /base64/);
});

test('CSP: supabase origins and which paths get the policy', () => {
  assert.deepEqual(supabaseOrigins('https://a.supabase.co/rest/v1'), ['https://a.supabase.co', 'wss://a.supabase.co']);
  assert.deepEqual(supabaseOrigins(undefined), []);
  assert.deepEqual(supabaseOrigins('javascript:alert(1)'), []);
  for (const p of ['/', '/login', '/signup', '/watchlist', '/markets', '/edge/x', '/dev/gallery', '/apis']) assert.equal(cspApplies(p), true, p);
  for (const p of ['/api', '/api/search', '/api/health']) assert.equal(cspApplies(p), false, p);
});

test('CSP wiring: middleware sets the policy on request (for Next) and response, nonce per request, enforced headers kept', () => {
  const mw = read('middleware.ts');
  assert.match(mw, /const nonce = makeNonce\(\);/);
  assert.match(mw, /headers\.set\(NONCE_HEADER, csp\.nonce\);/);
  assert.match(mw, /headers\.set\(CSP_REPORT_ONLY_HEADER, csp\.value\);/);
  assert.match(mw, /response\.headers\.set\(CSP_REPORT_ONLY_HEADER, csp\.value\);/);
  assert.match(mw, /headers\.delete\('content-security-policy'\);/);
  assert.match(mw, /response = nextWithCsp\(request, csp\);/, 'the cookie-refresh response keeps the same policy');
  // Next only nonces scripts in a dynamic render: the auth pages render per request
  for (const f of ['app/(auth)/login/layout.tsx', 'app/(auth)/signup/layout.tsx']) assert.match(read(f), /export const dynamic = 'force-dynamic';/, f);
  // the enforced policy from PR 1.13 is still there
  const cfg = read('next.config.mjs');
  assert.match(cfg, /key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"/);
  assert.match(cfg, /key: 'X-Frame-Options', value: 'DENY'/);
});

// ── axe-core stays a dev dependency ─────────────────────────────────────────
test('axe-core: a dev dependency only, loaded only by the gallery route', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.devDependencies['axe-core'], 'in devDependencies');
  assert.ok(!pkg.dependencies['axe-core'], 'not a runtime dependency');
  const route = read('app/(gallery)/dev/gallery/axe/route.ts');
  assert.match(route, /if \(!galleryEnabled\(\)\) return new Response\('Not found', \{ status: 404 \}\);/);
  assert.doesNotMatch(route, /import[^;]*axe-core/, 'read from disk at request time, never bundled');
});

test('CSP: no inline <style> element in app/ or components/ (style-src-elem needs the nonce; CSS lives in .css files)', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const root = new URL('..', import.meta.url).pathname;
  const hits = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx|jsx)$/.test(n) && /<style[\s>]/.test(readFileSync(p, 'utf8').replace(/^\s*\/\/.*$/gm, ''))) hits.push(p.slice(root.length));
    }
  };
  walk(join(root, 'app'));
  walk(join(root, 'components'));
  assert.deepEqual(hits, []);
});
