// test/route-gates.test.js — route gates, middleware matcher, error bodies, id validation, response headers (pure).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isNonSessionApiPath } from '../lib/cron-route-status.mjs';
import { isCronBearer } from '../lib/cron-auth.mjs';
import { safeError, internalErrorBody, redactRunSummary } from '../lib/safe-error.mjs';
import { isValidMarketId } from '../lib/serve-market.mjs';
import { gammaUrl } from '../core/fetch.js';
import nextConfig from '../next.config.mjs';

const REF_RE = /^[0-9a-f]{8}$/;
const quiet = () => {};

test('non-session API paths: all seven use exact matching (no prefix exemptions)', () => {
  for (const p of ['/api/market', '/api/snapshot', '/api/backfill', '/api/scan', '/api/scan/', '/api/universe', '/api/calibration-refresh', '/api/score'])
    assert.equal(isNonSessionApiPath(p), true, p);
  for (const p of [
    '/api/marketx',
    '/api/markets',
    '/api/market-admin',
    '/api/snapshots',
    '/api/snapshot-dump',
    '/api/backfills',
    '/api/backfill-all',
    '/api/scan?x',
    '/api/scanx',
    '/api/calibration-refresher',
    '/api/search',
  ]) {
    assert.equal(isNonSessionApiPath(p), false, p);
  }
});

// The matcher must be a string literal in middleware.ts (Next analyzes it statically), so read it from source.
function middlewareMatcher() {
  const src = readFileSync(new URL('../middleware.ts', import.meta.url), 'utf8');
  const m = src.match(/matcher:\s*\[\s*'([^']+)'\s*\]/);
  assert.ok(m, 'middleware.ts declares a single-string matcher');
  return new RegExp(`^${m[1].replace(/\\\\/g, '\\')}$`);
}

test('middleware matcher: only Next static output and the listed static files skip the middleware', () => {
  const re = middlewareMatcher();
  for (const p of ['/_next/static/chunks/main.js', '/_next/static/css/app.css', '/_next/image', '/favicon.ico', '/icon.svg', '/manifest.webmanifest']) {
    assert.equal(re.test(p), false, `skips ${p}`);
  }
  for (const p of [
    '/',
    '/login',
    '/edge/x.png',
    '/calibration/x.svg',
    '/markets/a.jpg',
    '/x.webp',
    '/edge/a.gif',
    '/api/market',
    '/api/marketx',
    '/favicon.ico/x',
    '/favicon.icox',
    '/_next/staticx',
    '/_next/imagex',
    '/watchlist',
    '/icon.svgx',
    '/icon.svg/x',
    '/x/icon.svg',
    '/manifest.webmanifestx',
    '/manifest.webmanifest/x',
    '/edge/manifest.webmanifest',
  ]) {
    assert.equal(re.test(p), true, `runs on ${p}`);
  }
});

test('cron bearer: exact constant-time match, fails closed without a secret', () => {
  assert.equal(isCronBearer('Bearer s3cret', 's3cret'), true);
  assert.equal(isCronBearer('Bearer s3cret ', 's3cret'), false);
  assert.equal(isCronBearer('Bearer wrong!', 's3cret'), false);
  assert.equal(isCronBearer('s3cret', 's3cret'), false);
  assert.equal(isCronBearer(null, 's3cret'), false);
  assert.equal(isCronBearer('Bearer ', ''), false);
  assert.equal(isCronBearer('Bearer undefined', undefined), false);
});

test('safeError: 8-hex ref, generic message, detail only in the server log', () => {
  const lines = [];
  const e = new Error('relation "x" does not exist at https://abc.supabase.co key=sk_live');
  const { ref, userMessage } = safeError(e, 'ctx', (...a) => lines.push(a.join(' ')));
  assert.match(ref, REF_RE);
  assert.equal(userMessage, 'internal');
  assert.ok(!userMessage.includes('relation'));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(ref) && lines[0].includes('relation "x"') && lines[0].includes('ctx'));
  assert.notEqual(safeError(e, 'ctx', quiet).ref, ref, 'refs differ per call');
  assert.match(safeError('plain string', 'ctx', quiet).ref, REF_RE);
  assert.match(safeError(undefined, 'ctx', quiet).ref, REF_RE);
});

test('internalErrorBody: exactly { error: "internal", ref }', () => {
  const body = internalErrorBody(new Error('secret detail'), 'ctx', quiet);
  assert.deepEqual(Object.keys(body).sort(), ['error', 'ref']);
  assert.equal(body.error, 'internal');
  assert.match(body.ref, REF_RE);
  assert.ok(!JSON.stringify(body).includes('secret detail'));
});

test('redactRunSummary: keeps machine fields and stage labels, drops raw error text', () => {
  const out = redactRunSummary(
    {
      status: 'aborted',
      events: 3,
      ms: 10,
      reason: 'readUniverse failed: permission denied for table x',
      calibration: 'aborted',
      calReason: 'connect ECONNREFUSED 10.0.0.1:5432',
    },
    'scan',
    quiet,
  );
  assert.equal(out.status, 'aborted');
  assert.equal(out.events, 3);
  assert.equal(out.calibration, 'aborted');
  assert.equal(out.reason, 'readUniverse failed');
  assert.equal(out.calReason, 'internal');
  assert.match(out.ref, REF_RE);
  assert.ok(!JSON.stringify(out).includes('permission denied') && !JSON.stringify(out).includes('ECONNREFUSED'));
  // known machine codes pass through untouched
  assert.equal(redactRunSummary({ status: 'aborted', reason: 'budget_no_progress' }, 's', quiet).reason, 'budget_no_progress');
  assert.equal(
    redactRunSummary({ status: 'aborted', reason: 'no_watermark (run scripts/ops/calibration-backfill.mjs --apply first)' }, 's', quiet).reason,
    'no_watermark (run scripts/ops/calibration-backfill.mjs --apply first)',
  );
  assert.equal(redactRunSummary({ status: 'aborted', reason: 'universe_stale' }, 's', quiet).reason, 'universe_stale');
});

test('market id validation rejects query/path characters', () => {
  for (const id of ['spacex-ipo-closing-market-cap-above', 'a', 'a.b_c-1']) assert.equal(isValidMarketId(id), true, id);
  for (const id of ['', ' ', 'a&limit=1', 'a#b', 'a/b', 'a%26b', 'a b', '-a', 'x'.repeat(201), null, undefined, 42]) {
    assert.equal(isValidMarketId(id), false, String(id));
  }
});

test('gammaUrl encodes the slug and leaves valid slugs unchanged', () => {
  assert.equal(gammaUrl('spacex-ipo.x_1'), 'https://gamma-api.polymarket.com/events?slug=spacex-ipo.x_1');
  assert.equal(gammaUrl('a&limit=1#x'), 'https://gamma-api.polymarket.com/events?slug=a%26limit%3D1%23x');
});

test('next.config headers(): all five response headers on every route', async () => {
  const rules = await nextConfig.headers();
  const all = rules.find((r) => r.source === '/:path*');
  assert.ok(all, 'a /:path* rule exists');
  const h = Object.fromEntries(all.headers.map(({ key, value }) => [key, value]));
  assert.equal(h['X-Frame-Options'], 'DENY');
  assert.equal(h['Content-Security-Policy'], "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.equal(h['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.equal(h['Permissions-Policy'], 'camera=(), microphone=(), geolocation=()');
});
