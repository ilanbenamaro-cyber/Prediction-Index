// test/http-transport.test.js — the ONE Polymarket HTTP client (lib/ingest/http.mjs) and core/'s injected transport.
// Hermetic: fake fetchImpl everywhere, fake timers for the 10 s timeout and the Retry-After wait.
//  - a hung upstream aborts at 10 s (not before), for core's transport and the ingest requestJson;
//  - one 5xx is retried once then succeeds; two 5xx fail loudly; 429 + Retry-After inside the budget waits and
//    retries; a Retry-After past the budget does not retry; 4xx is never retried;
//  - core's error message stays `<url> → <status> <statusText>` (statusFor → 502);
//  - D3: no file under core/ references the global fetch (comments and strings ignored), and every entry point that
//    imports a core/ fetcher installs the transport.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHttpTransport, requestJson, requestJsonRetry, parseRetryAfter, HttpError, USER_AGENT, DEFAULT_TIMEOUT_MS } from '../lib/ingest/http.mjs';
import { statusFor } from '../lib/serve-market.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function res(body, status = 200, headers = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : `S${status}`,
    headers: { get: (k) => h.get(String(k).toLowerCase()) ?? null },
    json: async () => body,
  };
}
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  fn.calls = calls;
  return fn;
}
const hung = () => new Promise(() => {}); // never settles and ignores the abort signal
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

// ── timeout ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('timeout: a hung upstream aborts at 10 s, not before (core transport; signal aborted; message names the url)', async () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 10_000);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const f = fakeFetch(() => hung());
    const t = createHttpTransport({ fetchImpl: f });
    let err = null,
      settled = false;
    const p = t
      .getJson('https://gamma-api.polymarket.com/events?slug=x')
      .catch((e) => {
        err = e;
      })
      .finally(() => {
        settled = true;
      });
    await flush();
    mock.timers.tick(9_999);
    await flush();
    assert.equal(settled, false, 'still waiting at 9.999 s');
    mock.timers.tick(1);
    await flush();
    await p;
    assert.equal(settled, true);
    assert.match(err.message, /^https:\/\/gamma-api\.polymarket\.com\/events\?slug=x timed out after 10000 ms$/);
    assert.equal(f.calls.length, 1, 'a timeout is not retried');
    assert.equal(f.calls[0].init.signal.aborted, true, 'the request signal is aborted');
  } finally {
    mock.timers.reset();
  }
});

test('timeout: a body that never finishes is cut at 10 s too (ingest requestJson; "network error" wording for withRetry)', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const f = fakeFetch(() => ({ ...res(null), json: () => hung() }));
    let err = null;
    const p = requestJson(f, 'clob /books', 'https://clob.polymarket.com/books', {}).catch((e) => {
      err = e;
    });
    await flush();
    mock.timers.tick(10_000);
    await flush();
    await p;
    assert.match(err.message, /^clob \/books network error: timed out after 10000 ms$/);
  } finally {
    mock.timers.reset();
  }
});

// ── retry ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('retry: one 5xx is retried once, then succeeds', async () => {
  const f = fakeFetch((u, i, n) => (n === 1 ? res({}, 502) : res({ ok: 1 })));
  const out = await createHttpTransport({ fetchImpl: f, retryDelayMs: 0 }).getJson('https://clob.polymarket.com/x');
  assert.deepEqual(out, { ok: 1 });
  assert.equal(f.calls.length, 2);
});

test("retry: two 5xx fail loudly with core's message (statusFor → 502), exactly two calls", async () => {
  const f = fakeFetch(() => res({}, 503));
  const err = await createHttpTransport({ fetchImpl: f, retryDelayMs: 0 })
    .postJson('https://clob.polymarket.com/midpoints', [{ token_id: 't' }])
    .catch((e) => e);
  assert.ok(err instanceof HttpError);
  assert.equal(err.message, 'https://clob.polymarket.com/midpoints → 503 S503');
  assert.equal(err.status, 503);
  assert.equal(statusFor(err), 502);
  assert.equal(f.calls.length, 2);
});

test('retry: 4xx (incl. 404) is never retried', async () => {
  const f = fakeFetch(() => res({}, 404));
  await assert.rejects(createHttpTransport({ fetchImpl: f, retryDelayMs: 0 }).getJson('https://x/y'), /→ 404/);
  assert.equal(f.calls.length, 1);
});

test('retry: 429 with Retry-After inside the budget waits that long, then retries', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const f = fakeFetch((u, i, n) => (n === 1 ? res({}, 429, { 'Retry-After': '3' }) : res({ ok: 2 })));
    const t = createHttpTransport({ fetchImpl: f, now: () => Date.now() });
    let out = null;
    const p = t.getJson('https://gamma-api.polymarket.com/markets?id=1').then((v) => {
      out = v;
    });
    await flush();
    assert.equal(f.calls.length, 1);
    mock.timers.tick(2_999);
    await flush();
    assert.equal(f.calls.length, 1, 'no retry before Retry-After elapses');
    mock.timers.tick(1);
    await flush();
    await p;
    assert.equal(f.calls.length, 2);
    assert.deepEqual(out, { ok: 2 });
  } finally {
    mock.timers.reset();
  }
});

test('retry: a Retry-After that does not fit the budget is not waited for — the 429 is thrown at once', async () => {
  const f = fakeFetch(() => res({}, 429, { 'Retry-After': '60' }));
  const err = await createHttpTransport({ fetchImpl: f, budgetMs: 20_000 })
    .getJson('https://x/y')
    .catch((e) => e);
  assert.equal(err.status, 429);
  assert.equal(err.retryAfterMs, 60_000);
  assert.equal(f.calls.length, 1);
});

test('retry: requestJsonRetry keeps the ingest wording; network errors are not retried by it', async () => {
  const f = fakeFetch(() => res({}, 500));
  await assert.rejects(
    requestJsonRetry(f, 'clob /books', 'https://clob.polymarket.com/books', {}, { retryDelayMs: 0 }),
    /^Error: clob \/books failed with HTTP 500$/,
  );
  assert.equal(f.calls.length, 2);
  const net = fakeFetch(() => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(
    requestJsonRetry(net, 'clob /books', 'https://clob.polymarket.com/books', {}, { retryDelayMs: 0 }),
    /clob \/books network error: fetch failed/,
  );
  assert.equal(net.calls.length, 1);
});

test('parseRetryAfter: seconds, HTTP-date, junk', () => {
  assert.equal(parseRetryAfter('2'), 2000);
  assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 4_000), 6000);
  assert.equal(parseRetryAfter('soon'), null);
  assert.equal(parseRetryAfter(null), null);
});

// ── wire format ─────────────────────────────────────────────────────────────────────────────────────────────────

test('core transport: one User-Agent, gzip, JSON POST body; network errors propagate unchanged', async () => {
  const f = fakeFetch(() => res({}));
  const t = createHttpTransport({ fetchImpl: f });
  await t.getJson('https://g/a');
  await t.postJson('https://c/b', [{ token_id: '1' }]);
  for (const c of f.calls) {
    assert.equal(c.init.headers['User-Agent'], USER_AGENT);
    assert.equal(c.init.headers['Accept-Encoding'], 'gzip');
    assert.ok(c.init.signal);
  }
  assert.equal(f.calls[0].init.method, undefined);
  assert.equal(f.calls[1].init.method, 'POST');
  assert.equal(f.calls[1].init.headers['Content-Type'], 'application/json');
  assert.equal(f.calls[1].init.body, '[{"token_id":"1"}]');
  const boom = new TypeError('fetch failed');
  const e = await createHttpTransport({
    fetchImpl: async () => {
      throw boom;
    },
  })
    .getJson('https://g/a')
    .catch((x) => x);
  assert.equal(e, boom);
});

test('core transport: the default fetchImpl is the global fetch looked up at call time', async () => {
  const orig = globalThis.fetch;
  const t = createHttpTransport();
  globalThis.fetch = async () => res({ swapped: true });
  try {
    assert.deepEqual(await t.getJson('https://g/a'), { swapped: true });
  } finally {
    globalThis.fetch = orig;
  }
});

// ── D3: core/ owns no network I/O ───────────────────────────────────────────────────────────────────────────────

/** Source with comments removed and string/template/regex literal CONTENTS blanked (enough of a JS lexer for this). */
function codeOnly(src) {
  let out = '',
    i = 0,
    prev = '';
  const regexAllowedAfter = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
  while (i < src.length) {
    const c = src[i],
      d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i = src.indexOf('*/', i + 2);
      i = i < 0 ? src.length : i + 2;
      out += ' ';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      out += c + c;
      prev = c;
      continue;
    }
    if (c === '/' && regexAllowedAfter.has(prev)) {
      i++;
      let inClass = false;
      while (i < src.length && (inClass || src[i] !== '/') && src[i] !== '\n') {
        if (src[i] === '\\') i++;
        else if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        i++;
      }
      i++;
      out += '/r/';
      prev = '/';
      continue;
    }
    out += c;
    if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? 'w' : c;
    i++;
  }
  return out;
}
const BARE_FETCH = /(?<![\w$])fetch(?![\w$])/;

function filesUnder(dir, exts) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
}

test('grep (lexer self-check): comments and strings are ignored, real code references are found', () => {
  assert.equal(BARE_FETCH.test(codeOnly("// fetch(url)\n/* globalThis.fetch */ const s = 'fetch(x)'; const t = `fetch`; const r = /fetch\\(/;")), false);
  for (const src of ['await fetch(url)', 'const f = globalThis.fetch;', 'x = cond ? fetch : null', "const r = /'/; fetch(u)"]) {
    assert.equal(BARE_FETCH.test(codeOnly(src)), true, src);
  }
  assert.equal(BARE_FETCH.test(codeOnly('fetchJson(u); http().getJson(u); a / b; refetch(x)')), false);
  // positive control on a real file that does use the global fetch
  assert.equal(BARE_FETCH.test(codeOnly(readFileSync(join(ROOT, 'lib/ingest/poller.mjs'), 'utf8'))), true);
});

test('D3: no file under core/ references the global fetch or imports a network module', () => {
  const files = filesUnder(join(ROOT, 'core'), ['.js', '.mjs', '.cjs', '.ts']);
  assert.ok(files.length > 20, `scanned ${files.length} core files`);
  const offenders = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    if (BARE_FETCH.test(codeOnly(src))) offenders.push(`${relative(ROOT, f)}: references fetch`);
    if (/\b(?:from|import)\s*\(?\s*['"](?:node:)?(?:http|https|http2|net|undici)['"]/.test(src))
      offenders.push(`${relative(ROOT, f)}: imports a network module`);
    if (/\bXMLHttpRequest\b|\bWebSocket\b/.test(codeOnly(src))) offenders.push(`${relative(ROOT, f)}: XMLHttpRequest/WebSocket`);
  }
  assert.deepEqual(offenders, []);
});

test('every non-test entry point that imports a core/ fetcher installs the HTTP transport', () => {
  const fetchSrc = readFileSync(join(ROOT, 'core/fetch.js'), 'utf8');
  const netFns = [...fetchSrc.matchAll(/^export async function (\w+)/gm)].map((m) => m[1]);
  assert.ok(netFns.includes('fetchLiveSnapshot') && netFns.includes('fetchEvent') && netFns.length >= 15, netFns.join(','));
  const files = ['lib', 'scripts', 'app', 'components'].flatMap((d) => filesUnder(join(ROOT, d), ['.js', '.mjs', '.ts', '.tsx']));
  const missing = [];
  let importers = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const used = [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]*core\/fetch(?:\.js)?['"]/g)]
      .flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]))
      .filter((n) => netFns.includes(n));
    if (!used.length) continue;
    importers++;
    if (!/core-transport\.mjs['"]/.test(src) && !/\bsetHttpTransport\s*\(/.test(src)) missing.push(`${relative(ROOT, f)} (${used.join(', ')})`);
  }
  assert.ok(importers >= 4, `found ${importers} importers`);
  assert.deepEqual(missing, []);
});
