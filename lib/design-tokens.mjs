// lib/design-tokens.mjs — read the design tokens out of app/globals.css and compute WCAG 2.x contrast (PR 5.0). Pure,
// zero imports: the caller passes the CSS text. Used by test/design-tokens.test.js (the contrast floors and the
// "no literal outside the token block" rule) and the UI gallery's tokens page.
//
// The token block is the text between the `/* TOKENS:BEGIN */` and `/* TOKENS:END */` markers in globals.css.

export const BEGIN = '/* TOKENS:BEGIN */';
export const END = '/* TOKENS:END */';

/** Split globals.css into the token block and everything else. Throws when the markers are missing or out of order. */
export function splitTokenBlock(css) {
  const b = css.indexOf(BEGIN);
  const e = css.indexOf(END);
  if (b < 0 || e < 0 || e < b) throw new Error('design-tokens: TOKENS:BEGIN / TOKENS:END markers missing or out of order');
  if (css.indexOf(BEGIN, b + 1) >= 0 || css.indexOf(END, e + 1) >= 0) throw new Error('design-tokens: token markers appear twice');
  return { block: css.slice(b + BEGIN.length, e), before: css.slice(0, b), after: css.slice(e + END.length) };
}

/** `--name: value;` declarations of the token block, in order: [{name, value}] (comments stripped). */
export function parseTokens(css) {
  const { block } = splitTokenBlock(css);
  const text = block.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  for (const m of text.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) out.push({ name: m[1], value: m[2].trim() });
  return out;
}

/** Map of token name -> value, with `var(--x)` aliases followed to their final value (cycles throw). */
export function resolveTokens(css) {
  const raw = new Map(parseTokens(css).map((t) => [t.name, t.value]));
  const resolve = (name, seen = new Set()) => {
    if (seen.has(name)) throw new Error(`design-tokens: alias cycle at ${name}`);
    seen.add(name);
    const v = raw.get(name);
    if (v == null) return null;
    const alias = v.match(/^var\((--[a-z0-9-]+)\)$/i);
    return alias ? resolve(alias[1], seen) : v;
  };
  return new Map([...raw.keys()].map((k) => [k, resolve(k)]));
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** '#abc' / '#aabbcc' -> [r, g, b] 0..255, else null. */
export function hexToRgb(hex) {
  const m = String(hex).trim().match(HEX);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

/** WCAG 2.x relative luminance of an opaque hex colour. */
export function luminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) throw new Error(`design-tokens: not an opaque hex colour: ${hex}`);
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb.map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio (1..21) between two opaque hex colours. */
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** The contrast floors PR 5.0 enforces: [foreground token, background token, minimum ratio, why]. */
export const SURFACES = Object.freeze(['--bg', '--bg-sunk', '--surface-1', '--surface-2', '--surface-3']);
export const FLOORS = Object.freeze([
  ...['--text', '--text-2', '--text-3'].flatMap((t) => SURFACES.map((s) => [t, s, 4.5, 'text (WCAG 1.4.3 AA)'])),
  ['--border-input', '--bg', 3, 'control boundary (WCAG 1.4.11)'],
  ['--g-ink', '--g', 7, 'label on a guaranteed button (AAA)'],
  ['--s-ink', '--s', 7, 'label on a statistical button (AAA)'],
  ...['--g', '--s', '--neg', '--info', '--focus', '--ch-1', '--ch-2', '--ch-3', '--ch-ref'].flatMap((t) =>
    SURFACES.map((s) => [t, s, 3, 'kind / state / chart mark (WCAG 1.4.11)']),
  ),
]);

/** Every floor with its computed ratio: [{fg, bg, min, why, ratio, ok}]. */
export function checkFloors(css) {
  const tokens = resolveTokens(css);
  return FLOORS.map(([fg, bg, min, why]) => {
    const a = tokens.get(fg);
    const b = tokens.get(bg);
    if (a == null || b == null) return { fg, bg, min, why, ratio: null, ok: false };
    const ratio = contrast(a, b);
    return { fg, bg, min, why, ratio, ok: ratio >= min };
  });
}
