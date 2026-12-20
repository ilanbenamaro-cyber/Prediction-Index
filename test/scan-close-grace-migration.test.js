// test/scan-close-grace-migration.test.js — static guards for migration 0028 (close-grace columns, plan R2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXPECTED } from '../lib/verify-grants-checks.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();
const UP = 'supabase/migrations/0028_scan_close_grace.sql';
const DOWN = 'supabase/migrations/0028_scan_close_grace_down.sql';

test('0028 adds absent_scans and gaps (int not null default 0, idempotent) to both current tables, additive only', () => {
  const up = sql(UP);
  for (const t of ['edges_current', 'calibration_current']) {
    assert.match(
      up,
      new RegExp(
        `alter table public\\.${t} add column if not exists absent_scans int not null default 0, add column if not exists gaps int not null default 0;`,
      ),
      t,
    );
    assert.match(up, new RegExp(`add constraint ${t}_absent_scans_nonneg check \\(absent_scans >= 0 and gaps >= 0\\);`), t);
  }
  assert.doesNotMatch(up, /drop column|drop table|alter column|create table|create (or replace )?(view|function)/);
  assert.doesNotMatch(up, /edge_events|calibration_events|edge_anchors|calibration_anchors/); // append-only logs untouched
});

test('0028 grants: revoked from public/anon/authenticated, service_role only; notify pgrst; no new relation for verify-grants', () => {
  const up = sql(UP);
  assert.match(up, /revoke all on public\.edges_current, public\.calibration_current from public, anon, authenticated;/);
  assert.match(up, /grant select, insert, update, delete on public\.edges_current, public\.calibration_current to service_role;/);
  assert.doesNotMatch(up, /grant[^;]*to (public|anon|authenticated)/);
  assert.match(up, /notify pgrst, 'reload schema';/);
  assert.deepEqual(EXPECTED.edges_current, {});
  assert.deepEqual(EXPECTED.calibration_current, {});
});

test('0028 down drops exactly the two columns and checks on both tables', () => {
  const down = sql(DOWN);
  for (const t of ['edges_current', 'calibration_current']) {
    assert.match(down, new RegExp(`alter table public\\.${t} drop constraint if exists ${t}_absent_scans_nonneg;`));
    assert.match(down, new RegExp(`alter table public\\.${t} drop column if exists absent_scans, drop column if exists gaps;`));
  }
  assert.match(down, /notify pgrst, 'reload schema';/);
});
