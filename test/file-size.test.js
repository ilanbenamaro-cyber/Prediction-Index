// PR 3.6: no source file over 600 lines, except core/fetch.js (the gamma/CLOB fetch layer, split separately).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MAX_LINES = 600;
const EXEMPT = new Set(['core/fetch.js']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(?:js|mjs|cjs|ts|tsx)$/.test(name) && !/\.d\.m?ts$/.test(name)) out.push(p);
  }
  return out;
}

test(`no source file in core/ lib/ app/ components/ scripts/ is over ${MAX_LINES} lines (core/fetch.js exempt)`, () => {
  const over = ['core', 'lib', 'app', 'components', 'scripts']
    .flatMap((d) => walk(join(ROOT, d)))
    .map((p) => [relative(ROOT, p), readFileSync(p, 'utf8').split('\n').length - 1])
    .filter(([p, n]) => n > MAX_LINES && !EXEMPT.has(p))
    .map(([p, n]) => `${p}: ${n}`);
  assert.deepEqual(over, []);
});
