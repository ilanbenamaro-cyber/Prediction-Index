// test/pages-public-set.test.js — GitHub Pages publishes the committed `docs/` folder as a website.
// Only the frozen legacy site and the v1 API belong there; internal notes (plans, designs, archives)
// live in `notes/`. This pins the tracked contents of `docs/` to the public allow-list so internal
// material cannot creep back onto the site. `docs/screenshots/` is gitignored and never committed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED_FILES = new Set(['docs/index.html', 'docs/note.html', 'docs/favicon.svg', 'docs/.nojekyll']);
const ALLOWED_PREFIX = 'docs/api/v1/';
const REQUIRED = [...ALLOWED_FILES, 'docs/api/v1/latest.json', 'docs/api/v1/methodology.json', 'docs/api/v1/schema.json'];

function trackedUnder(dir) {
  const out = execFileSync('git', ['ls-files', '-z', '--', dir], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\0').filter(Boolean);
}

test('docs/ (the Pages folder) tracks only the public allow-list', () => {
  const files = trackedUnder('docs');
  assert.ok(files.length >= REQUIRED.length, `expected git to list docs/, got ${files.length} files`);
  const extra = files.filter((f) => !ALLOWED_FILES.has(f) && !f.startsWith(ALLOWED_PREFIX));
  assert.deepEqual(extra, [], `internal material under docs/ is published by Pages; move it to notes/:\n${extra.join('\n')}`);
});

test('the public set is complete (site, favicon, .nojekyll, v1 API)', () => {
  const files = new Set(trackedUnder('docs'));
  for (const f of REQUIRED) {
    assert.ok(files.has(f), `${f} must stay tracked in docs/`);
    assert.ok(existsSync(join(ROOT, f)), `${f} must exist on disk`);
  }
});

test('the v1 API folder holds only data files (no notes slipped into it)', () => {
  const bad = trackedUnder('docs/api/v1').filter((f) => !/\.(json|csv)$/.test(f));
  assert.deepEqual(bad, [], `non-data files under docs/api/v1:\n${bad.join('\n')}`);
});
