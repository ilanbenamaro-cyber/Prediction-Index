// Hermetic: the pure parts of scripts/dry/measure-egress.mjs (read-only guard, row count, per-day projection).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertReadOnly, rowsFromContentRange, project, fmtBytes } from '../scripts/dry/egress-math.mjs';

const U = 'https://ref.supabase.co/rest/v1';

test('guard allows GET/HEAD anywhere and POST only to an allow-listed rpc', () => {
  assert.doesNotThrow(() => assertReadOnly('GET', `${U}/edges_current?select=id`));
  assert.doesNotThrow(() => assertReadOnly('head', `${U}/calibration_samples?select=*`));
  assert.doesNotThrow(() => assertReadOnly(undefined, `${U}/x`)); // fetch default method is GET
  assert.doesNotThrow(() => assertReadOnly('POST', `${U}/rpc/calibration_aggregates`, ['calibration_aggregates']));
});

test('guard refuses every write shape', () => {
  for (const m of ['POST', 'PATCH', 'PUT', 'DELETE']) {
    assert.throws(() => assertReadOnly(m, `${U}/edges_current`, ['calibration_aggregates']), /READ-ONLY GUARD/);
  }
  assert.throws(() => assertReadOnly('POST', `${U}/rpc/some_writer`, ['calibration_aggregates']), /READ-ONLY GUARD/);
  assert.throws(() => assertReadOnly('POST', `${U}/rpc/calibration_aggregates`), /READ-ONLY GUARD/); // not allow-listed
  assert.throws(() => assertReadOnly('POST', 'not a url', ['calibration_aggregates']), /READ-ONLY GUARD/);
});

test('rows from Content-Range', () => {
  assert.equal(rowsFromContentRange('0-999/*'), 1000);
  assert.equal(rowsFromContentRange('1000-1336/1337'), 337);
  assert.equal(rowsFromContentRange('*/0'), 0);
  assert.equal(rowsFromContentRange('*/12345'), 0);
  assert.equal(rowsFromContentRange(undefined), 0);
});

test('projection multiplies crons by perDay and groups pages per view', () => {
  const P = project([
    { name: 'scan.edges.readCurrent', kind: 'cron', perDay: 1440, plain: 1000, gzip: 250 },
    { name: 'score.readLiveScores', kind: 'cron', perDay: 24, plain: 10, gzip: 5 },
    { name: 'page.trackRecord.scores', kind: 'page', perDay: 0, plain: 300, gzip: 30 },
    { name: 'page.trackRecord.signalLogs', kind: 'page', perDay: 0, plain: 700, gzip: 70 },
    { name: 'page.home.opportunities', kind: 'page', perDay: 0, plain: 5, gzip: 2 },
  ]);
  assert.deepEqual(P.cron, { plain: 1440 * 1000 + 240, gzip: 1440 * 250 + 120, lowerBound: false });
  assert.equal(P.rows[0].plainDay, 1_440_000);
  assert.equal(P.rows[2].plainDay, 0); // pages are never in the cron total
  assert.deepEqual(P.pages.get('page.trackRecord'), { plain: 1000, gzip: 100, lowerBound: false });
  assert.deepEqual(P.pages.get('page.home'), { plain: 5, gzip: 2, lowerBound: false });
  assert.equal(P.lowerBound, false);
});

test('an errored call makes the totals a lower bound and counts only its partial bytes', () => {
  const P = project([
    { name: 'a', kind: 'cron', perDay: 2, plain: 100, gzip: 10 },
    { name: 'b', kind: 'cron', perDay: 24, plain: 7, gzip: null, error: '57014 statement timeout' },
    { name: 'page.x.ok', kind: 'page', perDay: 0, plain: 1, gzip: 1 },
  ]);
  assert.equal(P.lowerBound, true);
  assert.deepEqual(P.cron, { plain: 200 + 168, gzip: 20, lowerBound: true });
  assert.equal(P.pages.get('page.x').lowerBound, false); // a cron error does not taint page totals
});

test('fmtBytes', () => {
  assert.equal(fmtBytes(512), '512 B');
  assert.equal(fmtBytes(2048), '2.0 KiB');
  assert.equal(fmtBytes(3 * 1024 * 1024), '3.00 MiB');
  assert.equal(fmtBytes(null), '-');
});
