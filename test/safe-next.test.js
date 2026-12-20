// test/safe-next.test.js — the post-sign-in `next` target (FE P1-10): same-origin paths only, deep links survive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeNext, sameOriginPath, loginNextParam, MAX_NEXT } from '../lib/safe-next.mjs';

test('safeNext accepts same-origin paths and keeps path + query + hash', () => {
  for (const [input, want] of [
    ['/', '/'],
    ['/markets?m=x', '/markets?m=x'],
    ['/markets?m=will-trump-win-2028&tab=raw', '/markets?m=will-trump-win-2028&tab=raw'],
    ['/edge/abc-123#legs', '/edge/abc-123#legs'],
    ['/watchlist?m=a%2Fb', '/watchlist?m=a%2Fb'],
    ['/markets?q=100%25', '/markets?q=100%25'],
    ['/markets?q=100%', '/markets?q=100%'],
    ['/a/./b/../c', '/a/c'],
    ['/javascript:alert(1)', '/javascript:alert(1)'], // a same-origin PATH named like a scheme is harmless
  ])
    assert.equal(safeNext(input), want, input);
});

test('safeNext rejects open-redirect shapes (absolute, scheme, protocol-relative, backslash, encoded, dot tricks)', () => {
  const evil = [
    'https://evil.example',
    'http://evil.example/x',
    'HTTPS://evil.example',
    'ftp://evil.example',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:x',
    '//evil.example',
    '//evil.example/markets',
    '///evil.example',
    '////evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    '\\/evil.example',
    '/\\/evil.example',
    '/x\\..\\..\\/evil',
    '%2F%2Fevil.example',
    '/%2F/evil.example',
    '/%2F%2Fevil.example',
    '/%2f%2fevil.example',
    '%2f%2fevil.example',
    '/%5Cevil.example',
    '/%5cevil.example',
    '%5C%5Cevil.example',
    '/%252F%252Fevil.example',
    '/%25252F%25252Fevil.example',
    '%252F%252Fevil.example',
    '/.//evil.example',
    '/..//evil.example',
    '/a/../..//evil.example',
    '/%2e/%2fevil.example',
    '/%2E%2E//evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    '/\r/evil.example',
    '/%09/evil.example',
    '/%0A/evil.example',
    ' //evil.example',
    '\t//evil.example',
    '/x\u0000',
    '/%00',
    'evil.example',
    'markets?m=x',
    '',
    '?next=/x',
    '#/x',
    'https:evil.example',
    'http:/evil.example',
  ];
  for (const v of evil) assert.equal(safeNext(v), '/', JSON.stringify(v));
});

test('safeNext rejects non-strings, oversize input, and sign-in loops; honours a custom fallback', () => {
  for (const v of [undefined, null, 42, {}, ['/markets'], '/'.padEnd(MAX_NEXT + 1, 'a')]) assert.equal(safeNext(v), '/');
  for (const v of ['/login', '/login?next=/markets', '/signup', '/signup/x', '/login#x']) assert.equal(safeNext(v), '/', v);
  assert.equal(safeNext('/loginx'), '/loginx'); // only the auth routes themselves
  assert.equal(safeNext('//evil.example', '/markets'), '/markets');
  assert.equal(sameOriginPath('//evil.example'), null);
  assert.equal(sameOriginPath('/markets'), '/markets');
});

test('safeNext output is always a single-slash same-origin path (property check over generated inputs)', () => {
  const parts = ['/', '//', '\\', '%2F', '%5C', '%252F', '.', '..', 'evil.example', '?', '#', '%2e', ':', 'http:', '\t'];
  let n = 0;
  for (const a of parts)
    for (const b of parts)
      for (const c of parts) {
        const out = safeNext(a + b + c);
        n++;
        assert.equal(out[0], '/', JSON.stringify(a + b + c));
        assert.notEqual(out[1], '/', JSON.stringify(a + b + c));
        assert.notEqual(out[1], '\\', JSON.stringify(a + b + c));
        assert.equal(new URL(out, 'https://app.example').origin, 'https://app.example', JSON.stringify(a + b + c));
      }
  assert.ok(n > 3000);
});

test('middleware next param: path + query, _rsc dropped, none for / or API paths', () => {
  assert.equal(loginNextParam('/markets', '?m=x'), '/markets?m=x');
  assert.equal(loginNextParam('/markets', '?m=x&_rsc=abc'), '/markets?m=x');
  assert.equal(loginNextParam('/edge/abc', ''), '/edge/abc');
  assert.equal(loginNextParam('/watchlist', '?m=a%2Fb'), '/watchlist?m=a%2Fb');
  assert.equal(loginNextParam('/', ''), null);
  assert.equal(loginNextParam('/', '?_rsc=1'), null);
  assert.equal(loginNextParam('/', '?tab=x'), '/?tab=x');
  assert.equal(loginNextParam('/api/search', '?q=trump'), null);
  assert.equal(loginNextParam('/api', ''), null);
});

test('deep link /markets?m=x round-trips: middleware redirect → login query → safeNext', () => {
  const next = loginNextParam('/markets', '?m=x');
  const login = new URL('https://app.example/login');
  login.searchParams.set('next', next);
  assert.equal(login.search, '?next=%2Fmarkets%3Fm%3Dx');
  const back = safeNext(new URL(login.href).searchParams.get('next'));
  assert.equal(back, '/markets?m=x');
  assert.equal(new URL(back, login.origin).href, 'https://app.example/markets?m=x');
});

test('an attacker-supplied ?next on /login never leaves the origin', () => {
  for (const v of ['//evil.example', 'https://evil.example', '/%2F%2Fevil.example', '/\\evil.example']) {
    const login = new URL('https://app.example/login');
    login.searchParams.set('next', v);
    const target = new URL(safeNext(login.searchParams.get('next')), login.origin);
    assert.equal(target.origin, 'https://app.example', v);
    assert.equal(target.pathname, '/', v);
  }
});
