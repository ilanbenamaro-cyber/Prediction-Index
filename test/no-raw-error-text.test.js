// test/no-raw-error-text.test.js — hermetic grep guard: no page or component prints raw error text (DB / upstream /
// auth server messages). Server code logs the detail with lib/safe-error.mjs and renders ErrorState with a ref;
// client code maps to plain copy. Every exception below is documented, and each must still match a real line (a
// stale allow-list entry fails too, so the guard keeps pointing at something real, D20).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx|ts|jsx|js|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

// app/api/* are JSON route handlers (no JSX); their >= 500 bodies are covered by lib/safe-error.mjs internalErrorBody.
const FILES = [...walk(join(ROOT, 'app')), ...walk(join(ROOT, 'components'))].map((p) => relative(ROOT, p)).filter((p) => !p.startsWith('app/api/'));

// A: raw error text read anywhere in a page / component file.
const RAW_SOURCE = /\b(?:error|err|e)\??\.message\b|\bbody\??\.error\b/;
// B: JSX printing an error-ish variable (it must be fed only by mapped copy or a ref). JSX children are written
// without inner spaces here (`{error}`); `{ error }` / `{ safeError }` are destructuring and imports.
const JSX_ERROR_VAR = /\{(?:error|err|e|[a-z]+Error|[a-z]+\.message)\}/;

/** [file, line substring, why it is safe] */
const ALLOW = [
  // A
  ['app/(app)/actions.ts', 'return e.message;', 'only for compute refusals with a 4xx code: copy written for the user in lib/compute.mjs'],
  ['app/(app)/actions.ts', 'safeError(new Error(body?.error', 'into safeError: logged server-side, the user sees a ref'],
  ['app/(app)/actions.ts', '(body?.error ?? `compute failed (${status})`)', 'status < 500 only: serveMarket 4xx copy (invalid id, unsupported)'],
  [
    'app/(auth)/signup/page.tsx',
    'mapSignupError(error.message)',
    'mapped: hook refusals get plain copy; GoTrue password-policy text passes (lib/signup-errors.mjs)',
  ],
  // (MarketDetailView's serve-error branch moved to lib/detail-data.mjs in PR 3.6: >= 500 → safeError ref, 4xx → copy;
  //  pinned by test/detail-data.test.js.)
  [
    'components/market/MarketPage.tsx',
    'message={d.message}',
    'lib/detail-data.mjs sets message only for status < 500 with serveMarket 4xx copy; >= 500 gets errorRef',
  ],
  // B
  ['app/(auth)/login/page.tsx', '{error}', 'set only from mapLoginError (lib/login-errors.mjs)'],
  ['app/(auth)/signup/page.tsx', '{error}', 'set only from mapSignupError or local validation copy'],
  ['components/zones/RefreshButton.tsx', '{error}', 'refreshMarket ActionResult.error: actionError() copy or a ref'],
  ['components/zones/AddToWatchlist.tsx', '{error}', 'addMarket ActionResult.error: actionError() copy or a ref'],
  ['components/zones/WatchlistRows.tsx', '{removeError}', 'removeMarket ActionResult.error: actionError() copy or a ref'],
  ['app/(auth)/reset-password/ResetRequestForm.tsx', '{state.message}', 'requestPasswordReset copy only (lib/password-reset.mjs constants)'],
  [
    'app/(auth)/reset-password/update/UpdatePasswordForm.tsx',
    '{state.message}',
    'updatePassword copy only (passwordProblem / mapUpdateError / PASSWORD_UPDATED)',
  ],
  ['components/zones/PendingMembers.tsx', '{mutationError}', 'set only via mutationFailed() (reason + ref) or fixed copy'],
];

const allowed = (file, line) => ALLOW.some(([f, sub]) => f === file && line.includes(sub));

test('no page or component reads or prints raw error text outside the documented allow-list', () => {
  const hits = [];
  for (const file of FILES) {
    readFileSync(join(ROOT, file), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if ((RAW_SOURCE.test(line) || JSX_ERROR_VAR.test(line)) && !allowed(file, line)) hits.push(`${file}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(hits, [], `raw error text reaches the UI:\n${hits.join('\n')}`);
});

test('every allow-list entry still matches a real line (no stale exceptions)', () => {
  for (const [file, sub, why] of ALLOW) {
    const src = readFileSync(join(ROOT, file), 'utf8');
    assert.ok(src.includes(sub), `stale allow-list entry ${file} "${sub}" (${why})`);
  }
});

test('the guard catches the patterns it exists for', () => {
  for (const bad of [
    '<div>{error.message}</div>',
    'msg = e.message',
    '{err?.message}',
    'message={body?.error}',
    '<span>{error}</span>',
    '{drawerError}',
    '{panel.message}',
  ]) {
    assert.ok(RAW_SOURCE.test(bad) || JSX_ERROR_VAR.test(bad), bad);
  }
  assert.ok(FILES.includes('app/(app)/page.tsx') && FILES.includes('app/(app)/markets/page.tsx') && FILES.length > 40, 'walks the real tree');
});
