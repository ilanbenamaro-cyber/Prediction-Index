// test/health.test.js — GET /api/health logic (pure: heartbeat rows + now → body/status) and its route/exemption.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { healthReport, HEALTH_LIMITS_SEC, HEALTH_JOBS } from '../lib/health.mjs';
import { HOSTED_VERCEL } from '../lib/freshness-schedule.mjs';
import { isNonSessionApiPath, PUBLIC_EXACT_API_PATHS } from '../lib/cron-route-status.mjs';

const NOW = Date.parse('2026-12-18T12:00:00.000Z');
const ago = (s) => new Date(NOW - s * 1000).toISOString();
const allFresh = () => HEALTH_JOBS.map((job) => ({ job, last_ok: ago(10) }));

test('limits: scan 5 min, universe 45 min, score 2 h, refresh 26 h, snapshot = hosted schedule threshold (17 h); no backfill', () => {
  assert.deepEqual(
    { ...HEALTH_LIMITS_SEC },
    {
      scan: 300,
      universe: 2700,
      score: 7200,
      'calibration-refresh': 93600,
      snapshot: 17 * 3600,
    },
  );
  assert.equal(HEALTH_LIMITS_SEC.snapshot, HOSTED_VERCEL.threshold_hours * 3600);
  assert.equal(HEALTH_JOBS.includes('backfill'), false);
});

test('all jobs fresh → 200, ok, per-job { ok, ageSec, limitSec } and universeAgeSec', () => {
  const { status, body } = healthReport({ kind: 'ok', rows: allFresh(), universeRefreshedAt: ago(120) }, NOW);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.universeAgeSec, 120);
  for (const job of HEALTH_JOBS) assert.deepEqual(body.jobs[job], { ok: true, ageSec: 10, limitSec: HEALTH_LIMITS_SEC[job] });
  assert.deepEqual(Object.keys(body).sort(), ['jobs', 'ok', 'universeAgeSec']);
});

test('boundary: age == limit is ok, limit + 1 s is red → 503', () => {
  const rows = allFresh().map((r) => (r.job === 'scan' ? { job: 'scan', last_ok: ago(300) } : r));
  assert.equal(healthReport({ kind: 'ok', rows, universeRefreshedAt: null }, NOW).status, 200);
  rows[0] = { job: 'scan', last_ok: ago(301) };
  const { status, body } = healthReport({ kind: 'ok', rows, universeRefreshedAt: null }, NOW);
  assert.equal(status, 503);
  assert.equal(body.ok, false);
  assert.deepEqual(body.jobs.scan, { ok: false, ageSec: 301, limitSec: 300 });
  assert.equal(body.jobs.universe.ok, true);
});

test('a job with no row or a null last_ok is red with ageSec null; extra rows (backfill) are ignored', () => {
  const rows = allFresh().filter((r) => r.job !== 'score');
  rows.push({ job: 'backfill', last_ok: ago(9e6) });
  const r1 = healthReport({ kind: 'ok', rows, universeRefreshedAt: null }, NOW);
  assert.equal(r1.status, 503);
  assert.deepEqual(r1.body.jobs.score, { ok: false, ageSec: null, limitSec: 7200 });
  assert.equal('backfill' in r1.body.jobs, false);
  const rows2 = allFresh().map((r) => (r.job === 'snapshot' ? { job: 'snapshot', last_ok: null } : r));
  assert.equal(healthReport({ kind: 'ok', rows: rows2, universeRefreshedAt: null }, NOW).body.jobs.snapshot.ok, false);
});

test('missing table → 503 not_configured; any read error → 503 unavailable (no error text)', () => {
  assert.deepEqual(healthReport({ kind: 'missing' }, NOW), { status: 503, body: { ok: false, reason: 'not_configured' } });
  assert.deepEqual(healthReport({ kind: 'error' }, NOW), { status: 503, body: { ok: false, reason: 'unavailable' } });
  assert.deepEqual(healthReport(undefined, NOW), { status: 503, body: { ok: false, reason: 'unavailable' } });
});

test('/api/health is exempt from the session gate by EXACT path only', () => {
  assert.deepEqual([...PUBLIC_EXACT_API_PATHS], ['/api/health']);
  assert.equal(isNonSessionApiPath('/api/health'), true);
  for (const p of ['/api/health/', '/api/health/x', '/api/healthz', '/api/health-admin', '/api/healt', '/health']) {
    assert.equal(isNonSessionApiPath(p), false, p);
  }
});

test('health route: public s-maxage=30, no bearer, no summary column read, uses healthReport', () => {
  const src = readFileSync(new URL('../app/api/health/route.ts', import.meta.url), 'utf8');
  assert.match(src, /'cache-control': 'public, s-maxage=30'/);
  assert.match(src, /healthReport\(input, Date\.now\(\)\)/);
  assert.doesNotMatch(src, /isCronBearer|CRON_SECRET|SERVICE_ROLE/);
  const store = readFileSync(new URL('../lib/cron-store.mjs', import.meta.url), 'utf8');
  assert.match(store, /from\('cron_heartbeat'\)\.select\('job,last_ok'\)/);
});

test('health.yml: every 15 min, issues: write only, no checkout or third-party actions, prod URL in env, all jobs', () => {
  const y = readFileSync(new URL('../.github/workflows/health.yml', import.meta.url), 'utf8');
  assert.match(y, /cron: '\*\/15 \* \* \* \*'/);
  assert.match(y, /^permissions:\n {2}issues: write\n\n/m);
  assert.doesNotMatch(y, /^\s*-?\s*uses:/m);
  assert.doesNotMatch(y, /secrets\./);
  assert.match(y, /^ {2}HEALTH_URL: https:\/\/polymarket-tracker-nu\.vercel\.app\/api\/health$/m);
  const jobs = y
    .match(/^ {2}HEALTH_JOBS: (.+)$/m)[1]
    .trim()
    .split(/\s+/);
  assert.deepEqual(jobs, [...HEALTH_JOBS]);
  assert.match(y, /"health: \$job red"/);
  assert.match(y, /gh issue close/);
});
