// test/design-tokens.test.js — the design-token contract (plan 10.2, PR 5.0; FE P1-6, P2-10, P2-11, VX P2-12).
//   1. WCAG contrast floors computed from app/globals.css itself (lib/design-tokens.mjs): --text-3 ≥ 4.5:1 on all five
//      surfaces, --border-input ≥ 3:1 on --bg, the kind inks ≥ 7:1 on their buttons (plus the other text and mark
//      floors in FLOORS).
//   2. No hex colour and no `font-size: <n>px` outside the token block, in app/ and components/ (.css .ts .tsx);
//      justified exceptions live in test/design-tokens-allow.json, each with a reason, and an unused entry fails.
//   3. The 10.2 removals stay removed, the PR 5.0 aliases are gone (PR 5.1) and unused, the type floor is 11px, and the
//      fonts are self-hosted at the 10.2 weights (no next/font/google: a build needs no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  splitTokenBlock,
  parseTokens,
  resolveTokens,
  contrast,
  checkFloors,
  luminance,
  chartPairs,
  deltaE,
  oklch,
  CHART_MIN_DE,
} from '../lib/design-tokens.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const CSS = read('app/globals.css');
const ALLOW = JSON.parse(read('test/design-tokens-allow.json'));

test('contrast(): the WCAG formula on known pairs', () => {
  assert.equal(Math.round(contrast('#000000', '#ffffff') * 100) / 100, 21);
  assert.equal(contrast('#fff', '#fff'), 1);
  assert.equal(Math.round(contrast('#767676', '#ffffff') * 100) / 100, 4.54); // the classic AA-passing grey
  assert.equal(Math.round(contrast('#777777', '#ffffff') * 100) / 100, 4.48); // …and the classic near-miss
  assert.equal(contrast('#123456', '#abcdef'), contrast('#abcdef', '#123456'));
  assert.throws(() => luminance('rgba(0,0,0,.5)'));
});

test('token block: present once, parsed, every 10.2 token defined', () => {
  const tokens = resolveTokens(CSS);
  for (const name of [
    '--bg',
    '--bg-sunk',
    '--surface-1',
    '--surface-2',
    '--surface-3',
    '--border',
    '--border-strong',
    '--border-input',
    '--text',
    '--text-2',
    '--text-3',
    '--g',
    '--g-ink',
    '--g-wash',
    '--s',
    '--s-ink',
    '--s-wash',
    '--neg',
    '--neg-wash',
    '--info',
    '--focus',
    '--ch-1',
    '--ch-2',
    '--ch-3',
    '--ch-ref',
    '--ch-band',
    '--radius',
    '--radius-sm',
    '--radius-pill',
  ]) {
    assert.ok(tokens.get(name), `${name} is defined`);
  }
  assert.match(splitTokenBlock(CSS).block, /color-scheme: dark;/, 'dark only (R13)');
});

test('WCAG floors: every pair meets its minimum (computed from globals.css)', () => {
  const rows = checkFloors(CSS);
  const failed = rows.filter((r) => !r.ok).map((r) => `${r.fg} on ${r.bg}: ${r.ratio?.toFixed(2) ?? 'undefined'} < ${r.min} (${r.why})`);
  assert.deepEqual(failed, []);
  const ratio = (fg, bg) => rows.find((r) => r.fg === fg && r.bg === bg).ratio;
  // the three the plan names, spelled out
  for (const s of ['--bg', '--bg-sunk', '--surface-1', '--surface-2', '--surface-3']) assert.ok(ratio('--text-3', s) >= 4.5, `--text-3 on ${s}`);
  assert.ok(ratio('--border-input', '--bg') >= 3);
  assert.ok(ratio('--g-ink', '--g') >= 7 && ratio('--s-ink', '--s') >= 7);
});

test('type scale: 11px floor, no size between 10.5 and the floor, the 10.2 steps', () => {
  const px = parseTokens(CSS)
    .filter((t) => t.name.startsWith('--fs-') && /px$/.test(t.value))
    .map((t) => [t.name, parseFloat(t.value)]);
  assert.deepEqual(
    px.map(([n]) => n),
    ['--fs-11', '--fs-12', '--fs-body', '--fs-15', '--fs-17', '--fs-21', '--fs-28', '--fs-40'],
  );
  assert.ok(
    px.every(([, v]) => v >= 11),
    'nothing below 11px',
  );
  assert.equal(px.find(([n]) => n === '--fs-body')[1], 13.5);
});

test('10.2 removals: no --border-focus, no teal --tier1 value, no 9.5/10.5px', () => {
  const tokens = parseTokens(CSS);
  assert.ok(!tokens.some((t) => t.name === '--border-focus'), '--border-focus (green) removed');
  assert.ok(!tokens.some((t) => t.name === '--tier1'), '--tier1 removed (PR 5.1)');
  assert.doesNotMatch(CSS, /\b(9\.5|10\.5)px/);
});

// PR 5.1: the PR 5.0 aliases are deleted, and nothing in app/ components/ lib/ still uses an old name.
const OLD_NAMES = [
  '--bg-base',
  '--bg-card',
  '--bg-card-2',
  '--bg-elev',
  '--text-muted',
  '--text-faint',
  '--c-high',
  '--c-med',
  '--c-low',
  '--c-flat',
  '--up',
  '--down',
  '--flat',
  '--accent-blue',
  '--accent-amber',
  '--accent-violet',
  '--tier1',
  '--accent-green-ink',
  '--accent-amber-ink',
  '--fs-micro',
  '--fs-tiny',
  '--fs-emph',
  '--fs-sec',
  '--fs-lg',
  '--fs-hero',
  '--t-fast',
];
test('PR 5.1: the deprecated aliases are gone from the token block and from every source file', () => {
  const tokens = parseTokens(CSS).map((t) => t.name);
  for (const n of OLD_NAMES) assert.ok(!tokens.includes(n), `${n} is not a token`);
  const files = [];
  const walk = (d) =>
    readdirSync(join(ROOT, d)).forEach((n) => {
      const p = join(d, n);
      if (statSync(join(ROOT, p)).isDirectory()) walk(p);
      else if (/\.(css|tsx?|mjs)$/.test(n)) files.push(p);
    });
  ['app', 'components', 'lib'].forEach(walk);
  const re = new RegExp(`(${OLD_NAMES.join('|')})(?![\\w-])`);
  const hits = files.flatMap((f) =>
    readFileSync(join(ROOT, f), 'utf8')
      .split('\n')
      .map((l, i) => [f, i + 1, l])
      .filter(([, , l]) => re.test(l))
      .map(([f, i, l]) => `${f}:${i}: ${l.trim()}`),
  );
  assert.deepEqual(hits, []);
});

// ── chart palette (coordinator ruling, PR 5.0) ──────────────────────────────
test('chart palette: --ch-1 is the --info blue; every series pair ≥ 15 ΔE for normal, protan and deutan vision', () => {
  const t = resolveTokens(CSS);
  assert.equal(t.get('--ch-1'), t.get('--info'), 'R3: blue = the primary series');
  const pairs = chartPairs(CSS);
  assert.equal(pairs.length, 3);
  for (const p of pairs) {
    assert.ok(p.worst >= CHART_MIN_DE, `${p.a}↔${p.b}: normal ${p.normal.toFixed(1)}, protan ${p.protan.toFixed(1)}, deutan ${p.deutan.toFixed(1)}`);
  }
});

test('chart palette: --ch-2/--ch-3 sit in the dark lightness band, read as colour, and stay clear of the kind and loss hues', () => {
  const t = resolveTokens(CSS);
  const hueGap = (x, y) => {
    const d = Math.abs(x - y) % 360;
    return d > 180 ? 360 - d : d;
  };
  for (const ch of ['--ch-2', '--ch-3']) {
    const [L, C, h] = oklch(t.get(ch));
    assert.ok(L >= 0.48 && L <= 0.7, `${ch}: OKLCH L ${L.toFixed(3)} in the dark band 0.48–0.70`);
    assert.ok(C >= 0.1, `${ch}: chroma ${C.toFixed(3)} ≥ 0.10`);
    for (const k of ['--g', '--s', '--neg']) {
      assert.ok(hueGap(h, oklch(t.get(k))[2]) >= 40, `${ch}: hue at least 40° from ${k}`);
      assert.ok(deltaE(t.get(ch), t.get(k)) >= 20, `${ch}: ΔE ≥ 20 from ${k}`);
    }
  }
});

test('chart palette maths match the dataviz validator (validate_palette.js) on its own numbers', () => {
  // values printed by the skill's validator for "#8ab4ff,#00909c,#964afe" --pairs all (2026-12-19)
  const r1 = (x) => Math.round(x * 10) / 10;
  assert.equal(r1(deltaE('#00909c', '#8ab4ff')), 20.2);
  assert.equal(r1(deltaE('#964afe', '#00909c', 'deutan')), 16.8);
  assert.equal(r1(deltaE('#964afe', '#00909c', 'tritan')), 12.9);
  assert.equal(r1(deltaE('#a78bfa', '#8ab4ff')), 10.5, 'the replaced --ch-2 failed the normal-vision floor');
  assert.equal(r1(deltaE('#a78bfa', '#8ab4ff', 'deutan')), 6.7);
});

// ── no literals outside the token block ─────────────────────────────────────
const HEX_COLOUR = /(?<![\w&])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g; // not url(#id) refs: see below
const FONT_PX = /font-?size\s*:\s*['"]?\d*\.?\d+px/gi;
const JSX_FONT_NUM = /fontSize\s*[:=]\s*\{?\s*\d*\.?\d+(?![\d.]*(?:px|r?em|%|['"]))/g; // React reads a bare number as px

function walk(dir, out = []) {
  for (const name of readdirSync(join(ROOT, dir))) {
    const p = join(dir, name);
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out);
    else if (/\.(css|tsx?|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

function literalsIn(file, text) {
  const hits = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const code = line.replace(/url\(#[\w-]+\)/g, '').replace(/href="#[\w-]*"/g, ''); // fragment refs are ids, not colours
    for (const m of code.matchAll(HEX_COLOUR)) hits.push({ file, line: i + 1, literal: m[0], text: line.trim() });
    for (const m of code.matchAll(FONT_PX)) hits.push({ file, line: i + 1, literal: m[0].replace(/\s+/g, ' '), text: line.trim() });
    for (const m of code.matchAll(JSX_FONT_NUM)) hits.push({ file, line: i + 1, literal: m[0], text: line.trim() });
  });
  return hits;
}

function allLiterals() {
  const files = [...walk('app'), ...walk('components')];
  const hits = [];
  for (const f of files) {
    let text = readFileSync(join(ROOT, f), 'utf8');
    if (relative('.', f) === join('app', 'globals.css')) {
      const { before, after } = splitTokenBlock(text);
      // keep line numbers: blank the token block instead of cutting it out
      const blockLines = text.slice(before.length, text.length - after.length).split('\n').length - 1;
      text = before + '\n'.repeat(blockLines) + after;
    }
    hits.push(...literalsIn(f, text));
  }
  return hits;
}

test('no hex colour or font-size px literal outside the token block (allow-list needs a reason)', () => {
  const allowed = (h) => ALLOW.entries.some((a) => a.file === h.file && h.text.includes(a.match) && h.literal.includes(a.literal));
  const bad = allLiterals()
    .filter((h) => !allowed(h))
    .map((h) => `${h.file}:${h.line} ${h.literal} — ${h.text}`);
  assert.deepEqual(bad, [], 'use a token from the app/globals.css token block');
  for (const a of ALLOW.entries) assert.ok(typeof a.reason === 'string' && a.reason.length > 20, `allow entry needs a reason: ${a.match}`);
});

test('allow-list: every entry still matches something (no stale exceptions)', () => {
  const hits = allLiterals();
  const stale = ALLOW.entries.filter((a) => !hits.some((h) => h.file === a.file && h.text.includes(a.match) && h.literal.includes(a.literal)));
  assert.deepEqual(
    stale.map((a) => `${a.file}: ${a.match}`),
    [],
  );
});

test('the literal scan has teeth: it catches a hex colour and a px size, and skips url(#id)', () => {
  const t = '.x { color: #b9c0cc; font-size: 9.5px; fill: url(#cdf-fill-grad); }\nstyle={{ fontSize: "12px" }}\n<text fontSize={7} />';
  const found = literalsIn('x.css', t).map((h) => h.literal);
  assert.deepEqual(found, ['#b9c0cc', 'font-size: 9.5px', 'fontSize: "12px', 'fontSize={7']);
  assert.deepEqual(
    literalsIn('x.css', 'font-size: var(--fs-11); fontSize: "1rem"').map((h) => h.literal),
    [],
  );
});

test('fonts: self-hosted (no next/font/google), Inter variable, Plex Mono 400 and 600 only', () => {
  const layout = read('app/layout.tsx');
  assert.doesNotMatch(layout, /from 'next\/font\/google'/);
  assert.match(layout, /@fontsource-variable\/inter\/files\/inter-latin-wght-normal\.woff2/);
  const mono = [...layout.matchAll(/ibm-plex-mono-latin-(\d+)-normal\.woff2', weight: '(\d+)'/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(mono, [
    ['400', '400'],
    ['600', '600'],
  ]);
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.dependencies['@fontsource/ibm-plex-mono'], /^\d+\.\d+\.\d+$/, 'pinned exactly');
});

test('weights: no font-weight above 600 anywhere in app/ or components/', () => {
  const heavy = [...walk('app'), ...walk('components')].flatMap((f) =>
    [...readFileSync(join(ROOT, f), 'utf8').matchAll(/font-?weight\s*:\s*['"]?(700|800|900|bold(?:er)?)\b/gi)].map((m) => `${f}: ${m[0]}`),
  );
  assert.deepEqual(heavy, []);
});
