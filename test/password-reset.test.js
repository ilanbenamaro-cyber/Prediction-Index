// test/password-reset.test.js — SEC S-12: the password reset flow (lib/password-reset.mjs rules and copy, the Server
// Actions in app/(auth)/reset-password/actions.ts, the pages, the public paths and the login link). Hermetic: no
// Supabase call is made (the actions are checked by source; the forms render with react-dom/server).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as R from '../lib/password-reset.mjs';
import { isPublicPath, isPublicStaticPath, PASSWORD_RESET_PATHS, indexablePaths } from '../lib/public-paths.mjs';
import { TITLES, ROUTE_TITLES } from '../lib/page-titles.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('redirectTo is our own origin + /reset-password/update; a bad origin throws', () => {
  assert.equal(R.resetRedirectTo('https://prediction.example'), 'https://prediction.example/reset-password/update');
  assert.equal(R.resetRedirectTo('http://localhost:3000/'), 'http://localhost:3000/reset-password/update');
  for (const bad of ['', 'evil.example', 'https://a.example/path', 'javascript:alert(1)', 'https://a.example?x=1', null]) {
    assert.throws(() => R.resetRedirectTo(bad), /bad site origin/, String(bad));
  }
});

test('the same answer for every accepted address: only a rate limit or an outage differs', () => {
  assert.equal(R.requestOutcome(null), 'sent');
  // refusals that could depend on the address all read as "sent" (no account discovery)
  for (const e of [
    { status: 400, code: 'email_address_invalid' },
    { status: 404, code: 'user_not_found' },
    { status: 422, code: 'email_not_confirmed' },
    { status: 403 },
  ]) {
    assert.equal(R.requestOutcome(e), 'sent', JSON.stringify(e));
  }
  assert.equal(R.requestOutcome({ status: 429, code: 'over_email_send_rate_limit' }), 'rate_limited');
  assert.equal(R.requestOutcome({ status: 400, code: 'over_request_rate_limit' }), 'rate_limited');
  assert.equal(R.requestOutcome({ status: 500 }), 'unavailable');
  assert.equal(R.requestOutcome({ message: 'fetch failed' }), 'unavailable', 'network error: no status');
  assert.equal(R.requestCopy('sent'), R.RESET_SENT);
  assert.match(R.RESET_SENT, /^If an account uses that email/);
  assert.doesNotMatch(R.RESET_SENT + R.RESET_RATE_LIMITED + R.RESET_UNAVAILABLE, /not found|no account|doesn’t exist|unknown/i);
  assert.match(R.RESET_RATE_LIMITED, /Wait a few minutes/);
});

test('email, code and password checks', () => {
  assert.equal(R.normalizeEmail('  pat@example.test '), 'pat@example.test');
  for (const bad of ['', 'pat', 'pat@', '@x.y', 'a b@x.y', 'x'.repeat(250) + '@x.yz', 42, null]) assert.equal(R.normalizeEmail(bad), null, String(bad));
  assert.equal(R.validCode('3b2c1d4e-0000-4000-8000-1234567890ab'), true);
  for (const bad of ['', 'short', 'x'.repeat(129), 'abc def ghi jkl mno', '../../etc/passwd/xxxxxxxx', null])
    assert.equal(R.validCode(bad), false, String(bad));
  assert.equal(R.passwordProblem('longenough', 'longenough'), null);
  assert.equal(R.passwordProblem('short', 'short'), `Use at least ${R.MIN_PASSWORD} characters.`);
  assert.equal(R.passwordProblem('longenough', 'different1'), 'The two passwords don’t match.');
  assert.match(R.passwordProblem('é'.repeat(40), 'é'.repeat(40)), /at most 72/, '80 bytes: over bcrypt’s 72');
});

test('updateUser refusals become plain copy, never the raw text', () => {
  assert.match(R.mapUpdateError({ code: 'same_password', message: 'New password should be different from the old password.' }), /haven’t used/);
  assert.match(R.mapUpdateError({ code: 'weak_password', message: 'Password should contain at least one character of each: abc' }), /too weak/);
  assert.equal(R.mapUpdateError({ status: 401, message: 'Auth session missing!' }), R.LINK_EXPIRED);
  assert.match(R.mapUpdateError({ status: 500, message: 'internal: db detail' }), /^Couldn’t update the password/);
  assert.doesNotMatch(R.mapUpdateError({ status: 500, message: 'internal: db detail' }), /db detail/);
});

test('public paths: both reset pages, exact; never static, never in the sitemap', () => {
  assert.deepEqual([...PASSWORD_RESET_PATHS], ['/reset-password', '/reset-password/update']);
  assert.deepEqual([...PASSWORD_RESET_PATHS], [R.RESET_REQUEST_PATH, R.RESET_UPDATE_PATH]);
  for (const p of PASSWORD_RESET_PATHS) {
    assert.equal(isPublicPath(p), true, p);
    assert.equal(isPublicStaticPath(p), false, `${p} renders per request`);
  }
  for (const p of ['/reset-passwordx', '/reset-password/', '/reset-password/x', '/reset-password/update/x', '/Reset-Password'])
    assert.equal(isPublicPath(p), false, p);
  assert.ok(!indexablePaths({ publicTrackRecord: true }).some((p) => p.startsWith('/reset')));
  const gate = read('scripts/gates/verify-2c1-authgate.mjs');
  assert.match(gate, /for \(const p of PASSWORD_RESET_PATHS\)/);
  assert.match(gate, /'\/reset-password\/x', '\/reset-password\/update\/x'/);
});

test('actions: server-only, anon server client, redirectTo from siteUrl() (never the request host), same answer, courtesy limits', () => {
  const src = read('app/(auth)/reset-password/actions.ts');
  assert.match(src, /^'use server';/);
  assert.match(src, /resetPasswordForEmail\(email, \{ redirectTo: resetRedirectTo\(siteUrl\(\)\) \}\)/);
  assert.doesNotMatch(src, /get\('host'\)|x-forwarded-host|origin'\)/i, 'no request-derived origin');
  assert.doesNotMatch(src, /SERVICE_ROLE|service_role|supabase\/client/i);
  assert.match(src, /exchangeCodeForSession\(code\)/);
  assert.match(src, /if \(!validCode\(code\)\) return \{ ok: false \};/);
  // the password is set only for a live, verified session; other sessions are signed out after
  const upd = src.slice(src.indexOf('export async function updatePassword'));
  assert.ok(upd.indexOf('auth.getUser()') < upd.indexOf('auth.updateUser('), 'getUser before updateUser');
  assert.ok(upd.indexOf('auth.updateUser(') < upd.indexOf("signOut({ scope: 'others' })"), 'others signed out after');
  assert.match(src, /createRateLimiter\(\{ limit: 5, windowMs: 15 \* 60_000 \}\)/);
  assert.match(src, /createHash\('sha256'\)\.update\(email\.toLowerCase\(\)\)/, 'the limiter keys on a hash, not the address');
  assert.doesNotMatch(src, /safeError\([^)]*email/, 'the address is never logged');
});

test('the request form: generic success as status, errors as alerts, link back; the login page links here', async () => {
  const { ResetRequestForm } = await import('../app/(auth)/reset-password/ResetRequestForm.tsx');
  const html = renderToStaticMarkup(createElement(ResetRequestForm));
  assert.match(html, /data-field="reset-request"/);
  assert.match(html, /<input type="email" autoComplete="email" required="" maxLength="254" name="email"\/>/);
  assert.match(html, /Email me a reset link/);
  assert.match(html, /href="\/login"/);
  const login = read('app/(auth)/login/page.tsx');
  assert.match(login, /<Link href="\/reset-password" data-field="forgot-password">Forgot password\?<\/Link>/);
  const form = read('app/(auth)/reset-password/ResetRequestForm.tsx');
  assert.match(form, /role="alert" data-field="reset-error"/);
  assert.match(form, /role="status" data-field="reset-sent"/);
  assert.doesNotMatch(form, /@\/lib\/supabase|@supabase\//, 'no Supabase client in the browser');
});

test('the update form: no code and no session → a plain alert; a session → the two password fields', async () => {
  const { UpdatePasswordForm } = await import('../app/(auth)/reset-password/update/UpdatePasswordForm.tsx');
  const none = renderToStaticMarkup(createElement(UpdatePasswordForm, { code: null, signedIn: false }));
  assert.match(none, /role="alert" data-field="reset-link-problem">Open the reset link from your email/);
  assert.doesNotMatch(none, /type="password"/);
  const ready = renderToStaticMarkup(createElement(UpdatePasswordForm, { code: null, signedIn: true }));
  assert.equal((ready.match(/type="password"/g) ?? []).length, 2);
  assert.equal((ready.match(/autoComplete="new-password"/g) ?? []).length, 2);
  const checking = renderToStaticMarkup(createElement(UpdatePasswordForm, { code: '3b2c1d4e-0000-4000-8000-1234567890ab', signedIn: false }));
  assert.match(checking, /role="status" data-field="reset-checking"/);
  const src = read('app/(auth)/reset-password/update/UpdatePasswordForm.tsx');
  assert.match(src, /window\.history\.replaceState\(null, '', RESET_UPDATE_PATH\)/, 'the code is stripped from the address bar');
  assert.doesNotMatch(src, /@\/lib\/supabase|@supabase\//, 'no Supabase client in the browser');
  assert.match(read('app/(auth)/reset-password/layout.tsx'), /referrer: 'no-referrer'/);
});

test('titles: both pages have their own', () => {
  assert.equal(TITLES.resetPassword, 'Reset password');
  assert.equal(TITLES.resetPasswordUpdate, 'Choose a new password');
  assert.ok(ROUTE_TITLES.some((r) => r.route === '/reset-password/update' && r.key === 'resetPasswordUpdate'));
});
