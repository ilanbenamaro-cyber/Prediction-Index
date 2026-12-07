// test/cron-route-status.test.js — HTTP status for the edge cron routes + middleware exemptions (pure).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpStatusForRun, httpStatusForScore, isNonSessionApiPath } from '../lib/cron-route-status.mjs';

test('cron run status: 200 only on complete, 503 on aborted or anything else', () => {
  assert.equal(httpStatusForRun({ status: 'complete' }), 200);
  assert.equal(httpStatusForRun({ status: 'aborted', reason: 'universe_stale' }), 503);
  assert.equal(httpStatusForRun({ status: 'weird' }), 503);
  assert.equal(httpStatusForRun(null), 503);
});

test('non-session API paths: exact path or a sub-path, never a mere prefix', () => {
  for (const p of ['/api/scan', '/api/scan/', '/api/scan/x', '/api/universe', '/api/universe/y',
    '/api/market', '/api/market/abc', '/api/snapshot', '/api/backfill']) assert.equal(isNonSessionApiPath(p), true, p);
  for (const p of ['/api/scanner', '/api/scan-admin', '/api/universes', '/api/universe-dump', '/screener', '/api', '/']) {
    assert.equal(isNonSessionApiPath(p), false, p);
  }
});

test('/api/score is exempt (exact path or sub-path), /api/scores is not', () => {
  for (const p of ['/api/score', '/api/score/', '/api/score/x']) assert.equal(isNonSessionApiPath(p), true, p);
  for (const p of ['/api/scores', '/api/score-admin', '/api/scorer']) assert.equal(isNonSessionApiPath(p), false, p);
});

test('score run status: 200 only when complete with zero errors', () => {
  assert.equal(httpStatusForScore({ status: 'complete', errors: 0 }), 200);
  assert.equal(httpStatusForScore({ status: 'complete', errors: 1 }), 503);
  assert.equal(httpStatusForScore({ status: 'aborted', errors: 0 }), 503);
  assert.equal(httpStatusForScore({ status: 'complete' }), 503);
  assert.equal(httpStatusForScore(null), 503);
});
