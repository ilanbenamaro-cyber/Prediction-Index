// test/v1-archive-not-imported.test.js — docs/api/v1/ is a FROZEN archive that GitHub Pages
// keeps serving (the public provenance anchor). No live code may import or read it: the live
// record schema is core/schema/record.schema.json, and tests read copies under test/fixtures/.
// Audit CQ P0-2: when the schema lived in docs/api/v1, every schema change republished the
// "v1 API" and a cleanup of that folder would have broken validation of every record.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['core', 'lib', 'app', 'components', 'scripts'];
const EXT = /\.(c|m)?(j|t)sx?$|\.json$/;

// The retired v1 GitHub-Actions pipeline still writes/reads docs/api/v1. These scripts are
// scheduled for deletion (audit CQ P1-7); until then they are the ONLY allowed readers.
// Do not add to this list: a new reader of docs/api/v1 is the bug this test exists to catch.
const LEGACY_V1_SCRIPTS = new Set([
  'scripts/backfill.js',
  'scripts/seed-spacex.mjs',
  'scripts/send-emails.js',
  'scripts/snapshot.js',
  'scripts/verify-accuracy.js',
]);

// Literal path, or a path.join with separate segments ('docs', 'api', 'v1').
const PATTERNS = [/docs\/api\/v1/, /['"]docs['"]\s*,\s*['"]api['"]/, /['"]api['"]\s*,\s*['"]v1['"]/];

function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir); } catch { return out; }
  for (const name of entries) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (EXT.test(name)) out.push(p);
  }
  return out;
}

test('no file under core/ lib/ app/ components/ scripts/ imports or reads docs/api/v1', () => {
  const files = DIRS.flatMap((d) => walk(join(ROOT, d)));
  assert.ok(files.length > 50, `expected to scan the source tree, found ${files.length} files`);
  const offenders = [];
  for (const f of files) {
    const rel = relative(ROOT, f).split('\\').join('/');
    if (LEGACY_V1_SCRIPTS.has(rel)) continue;
    const src = readFileSync(f, 'utf8');
    src.split('\n').forEach((line, i) => {
      if (PATTERNS.some((re) => re.test(line))) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], `docs/api/v1 is a frozen archive; live code must not reference it:\n${offenders.join('\n')}`);
});

test('the legacy allowlist has no dead entries', () => {
  for (const rel of LEGACY_V1_SCRIPTS) {
    const src = readFileSync(join(ROOT, rel), 'utf8');
    assert.ok(PATTERNS.some((re) => re.test(src)), `${rel} no longer references docs/api/v1: drop it from the allowlist`);
  }
});

test('the live record schema lives in core/schema and validate.js imports it', () => {
  const v = readFileSync(join(ROOT, 'core/validate.js'), 'utf8');
  assert.match(v, /from '\.\/schema\/record\.schema\.json'/);
  const schema = JSON.parse(readFileSync(join(ROOT, 'core/schema/record.schema.json'), 'utf8'));
  assert.equal(schema.type, 'object');
});
