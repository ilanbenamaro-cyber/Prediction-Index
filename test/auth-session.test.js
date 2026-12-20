// test/auth-session.test.js — FE P1-3 / P1-4 / P1-10 / P2-12 wiring, checked from source (the files are TSX/TS that
// node --test cannot import; the bundle effect is measured from the build manifest, see the PR report).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const code = (p) => src(p).replace(/^\s*\/\/.*$/gm, ''); // drop comment lines so prose can't satisfy a check

test('sign-out is a Server Action that signs out server-side and redirects to /login', () => {
  const a = code('app/(app)/auth-actions.ts');
  assert.match(a, /^\s*'use server';/);
  assert.match(a, /export async function signOut\(/);
  assert.match(a, /from '@\/lib\/supabase\/server'/);
  assert.match(a, /\.auth\.signOut\(\)/);
  assert.match(a, /scope: 'local'/); // fallback when the global revoke fails
  assert.match(a, /redirect\('\/login'\)/);
});

test('the sign-out control is a server-rendered <form action={signOut}> with no browser Supabase client', () => {
  const b = code('components/ui/UserMenu.tsx');
  assert.doesNotMatch(b, /'use client'/);
  assert.doesNotMatch(b, /lib\/supabase\/client/);
  assert.doesNotMatch(b, /@supabase\//);
  assert.match(b, /import \{ signOut \} from '@\/app\/\(app\)\/auth-actions'/);
  assert.match(b, /<form action=\{signOut\}/);
  assert.match(b, /type="submit"/);
});

test('the (app) layout chrome does not import the browser Supabase client', () => {
  for (const p of [
    'app/(app)/layout.tsx',
    'components/ui/TopBar.tsx',
    'components/ui/UserMenu.tsx',
    'components/ui/NavLinks.tsx',
    'components/ui/BottomBar.tsx',
    'components/zones/MarketSearch.tsx',
    'components/zones/KeyboardShortcuts.tsx',
  ]) {
    assert.doesNotMatch(code(p), /lib\/supabase\/client|@supabase\/supabase-js/, p);
  }
});

test('the layout reads the user through the request-cached getSessionUser()', () => {
  const s = code('lib/auth/session.ts');
  assert.match(s, /^import 'server-only';/m);
  assert.match(s, /import \{ cache \} from 'react'/);
  assert.match(s, /export const getSessionUser = cache\(/);
  assert.match(s, /\.auth\.getClaims\(\)/);
  const l = code('app/(app)/layout.tsx');
  assert.match(l, /getSessionUser\(\)/);
  assert.doesNotMatch(l, /auth\.getUser\(/);
});

test('middleware verifies with getClaims and redirects to /login with next=<path+query>', () => {
  const m = code('middleware.ts');
  assert.match(m, /supabase\.auth\.getClaims\(\)/);
  assert.match(m, /loginUrl\.search = ''/);
  assert.match(m, /loginNextParam\(pathname, search\)/);
  assert.match(m, /loginUrl\.searchParams\.set\('next', next\)/);
  assert.match(m, /safeNext\(request\.nextUrl\.searchParams\.get\('next'\)\)/);
});

test('login and signup send the user to safeNext(next), never a raw param or a hard-coded /', () => {
  const login = code('app/(auth)/login/page.tsx');
  assert.match(login, /safeNext\(new URLSearchParams\(window\.location\.search\)\.get\('next'\)\)/);
  assert.match(login, /router\.replace\(nextFromLocation\(\)\)/);
  assert.doesNotMatch(login, /router\.push\('\/'\)/);
  const signup = code('app/(auth)/signup/page.tsx');
  assert.match(signup, /safeNext\(searchParams\.get\('next'\)\)/);
  assert.match(signup, /router\.replace\(next\)/);
  assert.doesNotMatch(signup, /router\.push\('\/'\)/);
});

test('watchlist mutations revalidate /watchlist only, never the whole layout', () => {
  const a = code('app/(app)/actions.ts');
  assert.doesNotMatch(a, /revalidatePath\('\/', 'layout'\)/);
  assert.equal((a.match(/revalidatePath\('\/watchlist'\)/g) ?? []).length, 2);
});

test('mutations keep the live getUser() check (getClaims is for reads only)', () => {
  const a = code('app/(app)/actions.ts');
  assert.ok((a.match(/supabase\.auth\.getUser\(\)/g) ?? []).length >= 2);
  assert.match(code('lib/watchlist.mjs'), /sb\.auth\.getUser\(\)/);
});
