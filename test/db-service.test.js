// PR 3.2 (CQ P2-2): ONE service-role client for server code, ONE set of missing-schema predicates and pagers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isMissingTable,
  isMissingFunction,
  isMissingColumn,
  readAllPages,
  keysetAll,
  MISSING_TABLE_CODES,
  MISSING_FUNCTION_CODES,
  MISSING_COLUMN_CODES,
} from '../lib/db/postgrest.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = /\.(mjs|js|ts|tsx|cjs)$/;
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (SRC.test(name) && !name.endsWith('.d.mts') && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}
// Server code that ships with the app. scripts/ are governed by test/read-only-client.test.js (operatorClients /
// createReadOnlyClient / assertDevTarget / mint inventory); test/ holds frozen legacy copies.
const SERVER_DIRS = ['lib', 'app', 'components', 'core'];
const serverFiles = () =>
  [
    ...SERVER_DIRS.flatMap((d) => walk(join(ROOT, d))),
    ...readdirSync(ROOT)
      .filter((f) => /\.(ts|mjs)$/.test(f) && !f.endsWith('.d.ts'))
      .map((f) => join(ROOT, f)),
  ].map((p) => relative(ROOT, p));

test('service key: only lib/db/service.mjs reads SUPABASE_SERVICE_ROLE_KEY or builds a service client', () => {
  const offenders = serverFiles()
    .filter((p) => p !== 'lib/db/service.mjs')
    .filter((p) => /SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE/.test(readFileSync(join(ROOT, p), 'utf8')));
  assert.deepEqual(offenders, [], 'use serviceClient() from lib/db/service.mjs');
});

test('supabase-js createClient: only service.mjs (service key) and read-only-client.mjs (injected) import it in server code', () => {
  const ALLOWED = ['lib/db/service.mjs']; // lib/read-only-client.mjs takes createClient as a parameter, imports nothing
  const offenders = serverFiles()
    .filter((p) => !ALLOWED.includes(p))
    .filter((p) => /from '@supabase\/supabase-js'/.test(readFileSync(join(ROOT, p), 'utf8')));
  assert.deepEqual(offenders, []);
});

test('no copy-pasted service singleton or missing-schema predicate outside lib/db', () => {
  const PATTERNS = [
    /let _client = null;/,
    /\.code === '(?:42P01|PGRST205|PGRST202|42883|42703|PGRST204)'/, // a local missing-schema test (wrappers call lib/db)
    /\[\s*'(?:42P01|PGRST205|PGRST202|42883|42703|PGRST204)'/, // a local code list
    /export async function (?:readAllPages|keysetAll)\b/,
  ];
  const offenders = [];
  for (const p of serverFiles()) {
    if (p.startsWith('lib/db/')) continue;
    // verify-*-checks classify gate probes for operator output (their own wider text match, on purpose)
    if (/^lib\/verify-[a-z-]+-checks\.mjs$/.test(p)) continue;
    const src = readFileSync(join(ROOT, p), 'utf8');
    for (const re of PATTERNS) if (re.test(src)) offenders.push(`${p} ~ ${re}`);
  }
  assert.deepEqual(offenders, []);
});

test('service.mjs re-exports the pure helpers; postgrest.mjs imports nothing', () => {
  const pure = readFileSync(join(ROOT, 'lib/db/postgrest.mjs'), 'utf8');
  assert.doesNotMatch(pure, /^import /m);
  assert.doesNotMatch(pure, /process\.env/);
  assert.match(readFileSync(join(ROOT, 'lib/db/service.mjs'), 'utf8'), /export \* from '\.\/postgrest\.mjs'/);
});

test('isMissingTable: codes, the generic texts, and the table-named form', () => {
  for (const code of MISSING_TABLE_CODES) assert.equal(isMissingTable({ code, message: '' }), true);
  assert.equal(isMissingTable({ code: 'X', message: 'relation "public.t" does not exist' }), true);
  assert.equal(isMissingTable({ code: 'X', message: 'Could not find the table public.t in the schema cache' }), true);
  assert.equal(isMissingTable({ code: '42703', message: 'column t.x does not exist' }), false);
  assert.equal(isMissingTable(null), false);
  assert.equal(isMissingTable({ code: 'X', message: 'scan_universe_cal not in schema cache' }, 'scan_universe_cal'), true);
  assert.equal(isMissingTable({ code: 'X', message: 'other_table does not exist' }, 'scan_universe_cal'), false);
});

test('isMissingFunction / isMissingColumn', () => {
  for (const code of MISSING_FUNCTION_CODES) assert.equal(isMissingFunction({ code }), true);
  assert.equal(isMissingFunction({ code: 'X', message: 'Could not find the function public.f' }), true);
  assert.equal(isMissingFunction({ code: '42P01' }), false);
  for (const code of MISSING_COLUMN_CODES) assert.equal(isMissingColumn({ code, message: 'column v.packed does not exist' }), true);
  assert.equal(isMissingColumn({ code: '42703', message: 'column v.packed does not exist' }, 'packed'), true);
  assert.equal(isMissingColumn({ code: '42703', message: 'column v.other does not exist' }, 'packed'), false);
  assert.equal(isMissingColumn({ code: '42703', message: 'column t.gaps does not exist' }, '(absent_scans|gaps)'), true);
  assert.equal(isMissingColumn({ code: '42P01', message: 'packed' }, 'packed'), false);
});

test('keysetAll: pages by key until a short page; filter applied; error thrown', async () => {
  const rows = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1 }));
  const calls = [];
  const client = {
    from: () => {
      const st = { gt: null, lim: 0, eq: null };
      const q = {
        select: () => q,
        eq: (k, v) => {
          st.eq = v;
          return q;
        },
        gt: (k, v) => {
          st.gt = v;
          return q;
        },
        order: () => q,
        limit: (n) => {
          st.lim = n;
          calls.push({ ...st });
          const from = st.gt ?? 0;
          return Promise.resolve({ data: rows.filter((r) => r.id > from).slice(0, n), error: null });
        },
      };
      return q;
    },
  };
  const got = await keysetAll(client, 't', 'id', 'id', { filter: (q) => q.eq('k', 1) });
  assert.equal(got.length, 2500);
  assert.deepEqual(
    calls.map((c) => c.gt),
    [null, 1000, 2000],
  );
  assert.ok(calls.every((c) => c.eq === 1 && c.lim === 1000));
  const bad = {
    from: () => {
      const q = { select: () => q, gt: () => q, order: () => q, limit: () => Promise.resolve({ data: null, error: { code: '42P01', message: 'x' } }) };
      return q;
    },
  };
  await assert.rejects(keysetAll(bad, 't', 'id', 'id'), (e) => e.code === '42P01');
});

test('readAllPages keeps the error code', async () => {
  await assert.rejects(
    readAllPages(async () => ({ data: null, error: { message: 'gone', code: 'PGRST205' } })),
    (e) => e.code === 'PGRST205' && /gone/.test(e.message),
  );
});
