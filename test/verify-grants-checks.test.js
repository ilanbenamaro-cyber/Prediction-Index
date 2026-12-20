// test/verify-grants-checks.test.js — the pure expectation logic behind scripts/gates/verify-grants.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXPECTED, CLIENT_ROLES, TABLE_PRIVILEGES, evaluateGrants, classifyReportCall } from '../lib/verify-grants-checks.mjs';

/** A report exactly matching an expectation table (the shape public.grants_report() returns). */
function reportFor(expected) {
  const rows = [];
  for (const [t, byRole] of Object.entries(expected)) {
    for (const role of CLIENT_ROLES) {
      const want = byRole[role] ?? [];
      for (const p of TABLE_PRIVILEGES) rows.push({ table_name: t, role, privilege: p, granted: want.includes(p) });
      for (const p of want.filter((x) => x.includes('('))) rows.push({ table_name: t, role, privilege: p, granted: true });
    }
  }
  return rows;
}
const set = (rows, t, role, p, granted) => rows.map((r) => (r.table_name === t && r.role === role && r.privilege === p ? { ...r, granted } : r));

test('a report matching EXPECTED passes and compares every (relation, role) pair', () => {
  const { failures, checked } = evaluateGrants(reportFor(EXPECTED));
  assert.deepEqual(failures, []);
  assert.equal(checked, Object.keys(EXPECTED).length * CLIENT_ROLES.length);
});

test('anon holds nothing anywhere in EXPECTED; every entry names only client roles', () => {
  for (const [t, byRole] of Object.entries(EXPECTED)) {
    assert.equal(byRole.anon, undefined, t);
    for (const k of Object.keys(byRole)) assert.ok(CLIENT_ROLES.includes(k), `${t}: ${k}`);
  }
});

test('the user-data posture: column-level update on profiles/org_membership, no table-level update anywhere', () => {
  assert.deepEqual([...EXPECTED.profiles.authenticated].sort(), ['SELECT', 'UPDATE(display_name)']);
  assert.deepEqual([...EXPECTED.org_membership.authenticated].sort(), ['DELETE', 'SELECT', 'UPDATE(status)']);
  for (const [t, byRole] of Object.entries(EXPECTED)) assert.ok(!(byRole.authenticated ?? []).includes('UPDATE'), t);
});

test('an extra table-level privilege fails, naming relation, role and privilege', () => {
  const rows = set(reportFor(EXPECTED), 'allowed_emails', 'anon', 'SELECT', true);
  const { failures } = evaluateGrants(rows);
  assert.deepEqual(failures, ['public.allowed_emails anon: unexpected SELECT']);
});

test('table-level UPDATE on profiles for authenticated fails even though column update is expected', () => {
  const rows = set(reportFor(EXPECTED), 'profiles', 'authenticated', 'UPDATE', true).filter((r) => r.privilege !== 'UPDATE(display_name)'); // a table grant hides the column row
  const { failures } = evaluateGrants(rows);
  assert.deepEqual(failures, ['public.profiles authenticated: unexpected UPDATE', 'public.profiles authenticated: missing UPDATE(display_name)']);
});

test('an unexpected column privilege fails', () => {
  const rows = [...reportFor(EXPECTED), { table_name: 'profiles', role: 'authenticated', privilege: 'UPDATE(email)', granted: true }];
  assert.deepEqual(evaluateGrants(rows).failures, ['public.profiles authenticated: unexpected UPDATE(email)']);
});

test('a missing expected privilege fails', () => {
  const rows = set(reportFor(EXPECTED), 'personal_watchlist', 'authenticated', 'INSERT', false);
  assert.deepEqual(evaluateGrants(rows).failures, ['public.personal_watchlist authenticated: missing INSERT']);
});

test('a reported relation absent from EXPECTED fails (new tables must be classified)', () => {
  const extra = { brand_new: {} };
  const rows = reportFor({ ...EXPECTED, ...extra });
  const { failures } = evaluateGrants(rows);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /^public\.brand_new: not in the expectation table/);
});

test('an expected relation absent from the report fails', () => {
  const rows = reportFor(EXPECTED).filter((r) => r.table_name !== 'signal_scores');
  const { failures, checked } = evaluateGrants(rows);
  assert.deepEqual(failures, ['public.signal_scores: expected but not reported (relation missing?)']);
  assert.equal(checked, (Object.keys(EXPECTED).length - 1) * CLIENT_ROLES.length);
});

test('a report lacking table-level rows for a role fails (no silent pass on an incomplete report)', () => {
  const rows = reportFor(EXPECTED).filter((r) => !(r.table_name === 'markets' && r.role === 'anon' && r.privilege === 'DELETE'));
  assert.deepEqual(evaluateGrants(rows).failures, ['public.markets anon: report lacks rows for DELETE']);
});

test('malformed rows, unknown roles and unknown privileges fail', () => {
  const base = reportFor(EXPECTED);
  assert.match(evaluateGrants([...base, { table_name: 'markets', role: 'anon', privilege: 'SELECT', granted: 'yes' }]).failures[0], /^malformed row/);
  assert.deepEqual(evaluateGrants([...base, { table_name: 'markets', role: 'service_role', privilege: 'SELECT', granted: true }]).failures, [
    'unexpected role "service_role" on markets',
  ]);
  assert.deepEqual(evaluateGrants([...base, { table_name: 'markets', role: 'anon', privilege: 'TRUNCATE', granted: true }]).failures, [
    'unexpected privilege "TRUNCATE" on markets',
  ]);
});

test('empty or non-array reports fail', () => {
  assert.deepEqual(evaluateGrants([]).failures, ['grants_report returned no rows']);
  assert.deepEqual(evaluateGrants(null).failures, ['grants_report returned a non-array']);
});

test('classifyReportCall: undeployed function is "missing" (not-run), other errors are failures', () => {
  assert.equal(classifyReportCall({ error: null, status: 200 }), 'ok');
  assert.equal(classifyReportCall({ error: { code: 'PGRST202', message: 'Could not find the function public.grants_report' }, status: 404 }), 'missing');
  assert.equal(classifyReportCall({ error: { code: '42883', message: 'function does not exist' }, status: 404 }), 'missing');
  assert.equal(classifyReportCall({ error: { code: '42501', message: 'permission denied for function grants_report' }, status: 403 }), 'error');
  assert.equal(classifyReportCall({ error: { message: 'Not Found' }, status: 404 }), 'error');
});
