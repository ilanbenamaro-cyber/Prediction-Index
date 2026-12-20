// test/rail-membership.test.js — the watchlist rail's org-membership reads on the server (bundle fix, 2026-12-19):
// lib/rail-membership.ts (pending banner + admin panels, fail closed), the Server Actions in app/(app)/org-actions.ts,
// and the guard that keeps the browser Supabase client out of every client component but the two auth forms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const { readRailMembership, panelFor, NO_MEMBERSHIP } = await import('../lib/rail-membership.ts');

const ORG_A = '00000000-0000-4000-8000-00000000000a';
const ORG_B = '00000000-0000-4000-8000-00000000000b';
const ME = '00000000-0000-4000-8000-0000000000ee';
const U1 = '00000000-0000-4000-8000-000000000001';

/** A fake PostgREST client: answers by table + the eq filters it saw; records every call. */
function fakeDb(answers, calls = []) {
  const builder = (table) => {
    const q = { table, eq: {}, in: null, single: false };
    const self = {
      select: (cols) => ((q.cols = cols), self),
      eq: (k, v) => ((q.eq[k] = v), self),
      in: (k, v) => ((q.in = [k, v]), self),
      maybeSingle: () => ((q.single = true), self),
      then: (resolve, reject) => {
        calls.push(q);
        try {
          resolve(answers(q));
        } catch (e) {
          reject(e);
        }
      },
    };
    return self;
  };
  return {
    from: builder,
    rpc: (fn, args) => {
      const q = { rpc: fn, args };
      calls.push(q);
      return Promise.resolve(answers(q));
    },
  };
}

test('no user: no banner, no panels, no query', async () => {
  const calls = [];
  const m = await readRailMembership(
    fakeDb(() => assert.fail('no query'), calls),
    null,
  );
  assert.deepEqual(m, NO_MEMBERSHIP);
  assert.equal(calls.length, 0);
});

test('a pending member: the banner, no panel (and no admin reads)', async () => {
  const calls = [];
  const db = fakeDb((q) => {
    if (q.table === 'org_membership' && q.eq.user_id === ME) return { data: [{ org_id: ORG_A, role: 'member', status: 'pending' }], error: null };
    return assert.fail(`unexpected ${JSON.stringify(q)}`);
  }, calls);
  const m = await readRailMembership(db, ME);
  assert.equal(m.pending, true);
  assert.deepEqual(panelFor(m, ORG_A), { kind: 'not-admin' });
  assert.equal(calls.length, 1, 'one read of the caller’s own rows');
  assert.equal(calls[0].cols, 'org_id, role, status');
});

test('an active admin: pending rows with display name and login email, the join code; other orgs not-admin', async () => {
  const db = fakeDb((q) => {
    if (q.table === 'org_membership' && q.eq.user_id === ME) {
      return {
        data: [
          { org_id: ORG_A, role: 'admin', status: 'active' },
          { org_id: ORG_B, role: 'member', status: 'active' },
        ],
        error: null,
      };
    }
    if (q.table === 'org_membership' && q.eq.org_id === ORG_A && q.eq.status === 'pending') {
      return { data: [{ user_id: U1, created_at: '2026-12-18T10:00:00Z' }], error: null };
    }
    if (q.table === 'org_join_codes' && q.eq.org_id === ORG_A) return { data: { code: 'ABCD1234', expires_at: null }, error: null };
    if (q.table === 'profiles') return { data: [{ id: U1, display_name: 'Pat' }], error: null };
    if (q.rpc === 'pending_member_emails') {
      assert.deepEqual(q.args, { p_org: ORG_A });
      return { data: [{ user_id: U1, email: 'pat@example.test' }], error: null };
    }
    return assert.fail(`unexpected ${JSON.stringify(q)}`);
  });
  const m = await readRailMembership(db, ME);
  assert.equal(m.pending, false);
  assert.deepEqual(panelFor(m, ORG_A), {
    kind: 'ready',
    pending: [{ user_id: U1, created_at: '2026-12-18T10:00:00Z', display_name: 'Pat', email: 'pat@example.test' }],
    joinCode: { code: 'ABCD1234', expiresAt: null },
  });
  assert.deepEqual(panelFor(m, ORG_B), { kind: 'not-admin' }, 'a member, not an admin: no panel');
});

test('fail closed: own-membership error → no banner, every org shows the error panel; admin read error → that org errors', async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const m = await readRailMembership(
      fakeDb(() => ({ data: null, error: { message: 'boom' } })),
      ME,
    );
    assert.equal(m.pending, false);
    assert.deepEqual(panelFor(m, ORG_A), { kind: 'error' });
    const thrown = await readRailMembership(
      fakeDb(() => {
        throw new Error('network');
      }),
      ME,
    );
    assert.deepEqual(panelFor(thrown, ORG_A), { kind: 'error' });
    const db = fakeDb((q) => {
      if (q.table === 'org_membership' && q.eq.user_id === ME) return { data: [{ org_id: ORG_A, role: 'admin', status: 'active' }], error: null };
      if (q.table === 'org_join_codes') return { data: null, error: { message: 'denied' } };
      return { data: [], error: null };
    });
    const m2 = await readRailMembership(db, ME);
    assert.deepEqual(panelFor(m2, ORG_A), { kind: 'error' });
  } finally {
    console.error = quiet;
  }
});

test('the email shown comes from pending_member_emails, never profiles.email', () => {
  const src = read('lib/rail-membership.ts');
  assert.match(src, /rpc\('pending_member_emails', \{ p_org: orgId \}\)/);
  assert.doesNotMatch(src, /select\('[^']*\bemail\b[^']*'\)/);
});

test('org-actions: server actions, live user check and UUID ids before any write; no database text returned', () => {
  const src = read('app/(app)/org-actions.ts');
  assert.match(src, /^'use server';/);
  for (const fn of ['approveMember', 'rejectMember', 'rotateJoinCode']) {
    const body = src.slice(src.indexOf(`export async function ${fn}`));
    const end = body.indexOf('\n}\n');
    const f = body.slice(0, end);
    assert.match(f, /if \(!isUuid\(orgId\)/, `${fn} validates ids first`);
    assert.ok(f.indexOf('signedInClient()') < f.search(/\.from\(|\.rpc\(/), `${fn} checks the user before the write`);
    assert.doesNotMatch(f, /error\.message|\.details|\.hint/, `${fn} returns no database text`);
  }
  assert.match(src, /auth\.getUser\(\)/);
  assert.doesNotMatch(src, /SERVICE_ROLE|service_role/i);
});

function clientFiles(dir, out = []) {
  for (const name of readdirSync(join(ROOT, dir))) {
    const p = join(dir, name);
    if (statSync(join(ROOT, p)).isDirectory()) clientFiles(p, out);
    else if (/\.tsx?$/.test(name) && /^'use client';/.test(read(p))) out.push(p);
  }
  return out;
}

test('bundle guard: only the sign-in and invite forms build a browser Supabase client', () => {
  const users = [...clientFiles('app'), ...clientFiles('components')].filter((f) => /from '@\/lib\/supabase\/client'/.test(read(f)));
  assert.deepEqual(users.sort(), ['app/(auth)/login/page.tsx', 'app/(auth)/signup/page.tsx']);
  for (const f of ['components/zones/PendingMembers.tsx', 'components/zones/PendingNotice.tsx', 'components/zones/WatchlistRows.tsx']) {
    assert.doesNotMatch(read(f), /supabase/, `${f} no longer touches Supabase`);
  }
});
