// test/cron-wiring.test.js — deterministic wiring between vercel.json crons, the route files, the shared bearer
// check (lib/cron-auth.mjs isCronBearer), the lease wrapper (lib/cron-run.mjs withCronJob) and the middleware
// exemptions (lib/cron-route-status.mjs). CQ P1-5 / gotcha 8: a bearer-authed route that is NOT exempt redirects
// to /login with a 200, so the cron looks green and does nothing. Pure: reads files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { CRON_LEASE_TTL_S } from '../lib/cron-run.mjs';
import { isNonSessionApiPath, NON_SESSION_API_PATHS, PUBLIC_EXACT_API_PATHS } from '../lib/cron-route-status.mjs';
import { isCronBearer } from '../lib/cron-auth.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const VERCEL = JSON.parse(read('vercel.json'));
const routeFile = (path) => `app${path}/route.ts`;
const jobOf = (path) => path.replace(/^\/api\//, '');
const CRON_PATHS = [...new Set(VERCEL.crons.map((c) => c.path))];
const API_ROUTES = readdirSync(new URL('../app/api/', import.meta.url), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(new URL(`../app/api/${d.name}/route.ts`, import.meta.url)))
  .map((d) => `/api/${d.name}`);
const BEARER_IMPORT = /import \{ isCronBearer \} from '@\/lib\/cron-auth\.mjs';/;

test('vercel.json has crons, each an /api/<name> path (the guard points at something real)', () => {
  assert.ok(CRON_PATHS.length >= 5, `expected the five cron routes, got ${CRON_PATHS.join(', ')}`);
  for (const p of CRON_PATHS) assert.match(p, /^\/api\/[a-z-]+$/, p);
});

test('every vercel.json cron path: has a route file, is session-exempt, imports isCronBearer and withCronJob', () => {
  for (const p of CRON_PATHS) {
    assert.ok(existsSync(new URL(`../${routeFile(p)}`, import.meta.url)), `${p}: no ${routeFile(p)}`);
    assert.equal(isNonSessionApiPath(p), true, `${p}: not exempt in lib/cron-route-status.mjs (would redirect to /login)`);
    const src = read(routeFile(p));
    assert.match(src, BEARER_IMPORT, `${p} imports isCronBearer`);
    assert.match(src, /import \{ withCronJob, CRON_LEASE_TTL_S \} from '@\/lib\/cron-run\.mjs';/, `${p} imports withCronJob`);
  }
});

test('every route that accepts the CRON_SECRET bearer is session-exempt; every exemption has a route file', () => {
  const bearerRoutes = API_ROUTES.filter((p) => /CRON_SECRET/.test(read(routeFile(p))));
  assert.ok(bearerRoutes.length >= CRON_PATHS.length);
  for (const p of bearerRoutes) {
    assert.equal(isNonSessionApiPath(p), true, `${p} reads CRON_SECRET but is not exempt`);
    assert.match(read(routeFile(p)), BEARER_IMPORT, `${p} must use the shared isCronBearer`);
    assert.match(read(routeFile(p)), /isCronBearer\(req\.headers\.get\('authorization'\), process\.env\.CRON_SECRET\)/, `${p} shared bearer check`);
  }
  for (const p of [...NON_SESSION_API_PATHS, ...PUBLIC_EXACT_API_PATHS]) {
    assert.ok(API_ROUTES.includes(p), `exemption ${p} has no app${p}/route.ts (dead exemption)`);
  }
  // every exempt non-public route is bearer-gated: an exemption without its own auth would be an open route
  for (const p of NON_SESSION_API_PATHS) assert.match(read(routeFile(p)), BEARER_IMPORT, `${p} exempt but not bearer-gated`);
});

test('no hand-rolled bearer compare anywhere in app/ (one timing-safe helper: lib/cron-auth.mjs)', () => {
  for (const p of API_ROUTES) assert.doesNotMatch(read(routeFile(p)), /timingSafeEqual/, p);
  assert.doesNotMatch(read('middleware.ts'), /timingSafeEqual/);
});

test('isCronBearer: unset secret, wrong length, wrong token fail; exact Bearer token passes', () => {
  assert.equal(isCronBearer('Bearer x', undefined), false);
  assert.equal(isCronBearer('Bearer ', ''), false);
  assert.equal(isCronBearer(null, 's3cret'), false);
  assert.equal(isCronBearer('Bearer s3cre', 's3cret'), false);
  assert.equal(isCronBearer('Bearer s3creT', 's3cret'), false);
  assert.equal(isCronBearer('bearer s3cret', 's3cret'), false);
  assert.equal(isCronBearer('Bearer s3cret', 's3cret'), true);
});

// ── lease wiring: every cron route runs through withCronJob (moved from cron-heartbeat-migration.test.js) ────
test('every route in vercel.json crons (and /api/backfill) uses withCronJob with its own job key and TTL', () => {
  const paths = [...CRON_PATHS, '/api/backfill'];
  assert.deepEqual(paths.map(jobOf).sort(), Object.keys(CRON_LEASE_TTL_S).sort(), 'one TTL per cron route');
  for (const p of paths) {
    const src = read(routeFile(p));
    const job = jobOf(p);
    assert.match(src, /import \{ withCronJob, CRON_LEASE_TTL_S \} from '@\/lib\/cron-run\.mjs';/, p);
    const calls = [...src.matchAll(/withCronJob\('([a-z-]+)', CRON_LEASE_TTL_S(?:\.([a-z]+)|\['([a-z-]+)'\])/g)];
    assert.ok(calls.length >= 1, `${p} calls withCronJob`);
    for (const c of calls) {
      assert.equal(c[1], job, `${p} heartbeat key`);
      assert.equal(c[2] ?? c[3], job, `${p} TTL key`);
    }
    // the bearer check runs BEFORE the lease (an unauthenticated call must not take the lease or write a heartbeat)
    assert.ok(src.indexOf('if (!authorized(req))') < src.indexOf('withCronJob('), `${p} auth before lease`);
    assert.ok(src.indexOf('if (!authorized(req))') >= 0, `${p} has the auth check`);
    assert.match(src, /isCronBearer\(req\.headers\.get\('authorization'\), process\.env\.CRON_SECRET\)/, `${p} shared bearer check`);
    assert.doesNotMatch(src, /timingSafeEqual/, `${p} no hand-rolled bearer compare`);
  }
});

test('backfill leases per market and keeps the lease through after()', () => {
  const src = read('app/api/backfill/route.ts');
  assert.match(src, /const leaseKey = `backfill:\$\{id\}`;/);
  assert.match(src, /schedule: \(task\) => after\(task\)/);
  assert.equal((src.match(/withCronJob\(/g) ?? []).length, 2, 'wait and async modes both wrapped');
});
