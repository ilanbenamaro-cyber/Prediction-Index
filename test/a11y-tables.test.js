// test/a11y-tables.test.js — PR 5.9 (FE P2-5 sweep): every <table> in app/ and components/ names itself with a
// <caption> and every header cell says what it heads (scope="col" | "row"). Source-level, so a new table cannot slip
// in without both. A table's caption may be visually hidden (className="sr-only"); it must still be there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx|jsx)$/.test(name)) out.push(p);
  }
  return out;
}

const files = [...walk(join(root, 'app')), ...walk(join(root, 'components'))];
/** each JSX opening tag of `name`, up to its closing `>` (attributes may span lines; `=>` inside braces skipped) */
function openingTags(src, name) {
  const tags = [];
  const re = new RegExp(`<${name}(?=[\\s>])`, 'g');
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + name.length + 1;
    let depth = 0;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    tags.push({ at: src.slice(0, m.index).split('\n').length, end: i + 1, tag: src.slice(m.index, i + 1) });
  }
  return tags;
}

test('every <table> has a <caption> as its first child', () => {
  const missing = [];
  let tables = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const t of openingTags(src, 'table')) {
      tables++;
      const after = src.slice(t.end);
      if (!/^\s*<caption[\s>]/.test(after)) missing.push(`${relative(root, f)}:${t.at}`);
    }
  }
  assert.ok(tables >= 15, `expected the known tables, found ${tables}`);
  assert.deepEqual(missing, [], `tables without a leading <caption>:\n${missing.join('\n')}`);
});

test('every <th> carries scope="col" or scope="row"', () => {
  const missing = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const t of openingTags(src, 'th')) {
      if (!/\sscope=(?:"(?:col|row)"|\{[^}]+\})/.test(t.tag)) missing.push(`${relative(root, f)}:${t.at}`);
    }
  }
  assert.deepEqual(missing, [], `<th> without scope:\n${missing.join('\n')}`);
});

test('every table scroll wrapper can be reached and scrolled with the keyboard (axe scrollable-region-focusable)', () => {
  const missing = [];
  let wrappers = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const t of openingTags(src, 'div')) {
      if (!/className="(?:dp-scroll|detail-table-wrap|opp-table-wrap|gal-scroll)"/.test(t.tag)) continue;
      wrappers++;
      if (!/tabIndex=\{0\}/.test(t.tag) || !/role="region"/.test(t.tag) || !/aria-label="[^"]+"/.test(t.tag)) missing.push(`${relative(root, f)}:${t.at}`);
    }
  }
  assert.ok(wrappers >= 13, `found ${wrappers} wrappers`);
  assert.deepEqual(missing, [], `scroll wrappers without tabIndex={0} role="region" aria-label:\n${missing.join('\n')}`);
});
