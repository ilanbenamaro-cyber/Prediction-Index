// test/migration-ledger.test.js — migration 0031 (schema_migrations), the probe table, the checksum and the
// ledger convention lint for every migration 0031 does not back-fill (CQ P2-8). Pure: reads files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import {
  PROBES,
  BACKFILLED,
  probeErrors,
  probeSql,
  parseMigrationFile,
  migrationChecksum,
  normalizeForChecksum,
  stripSqlComments,
  splitStatements,
  backfillSql,
  ledgerInsertSql,
  ledgerDeleteSql,
  lintLedgerConvention,
  evaluateLedger,
  LEDGER_MIGRATION,
} from '../lib/migration-ledger.mjs';
import { EXPECTED } from '../lib/verify-grants-checks.mjs';
import { classifyRestProbe } from '../scripts/gates/verify-migrations.mjs';

const DIR = new URL('../supabase/migrations/', import.meta.url);
const read = (f) => readFileSync(new URL(f, DIR), 'utf8');
const FILES = readdirSync(DIR).sort().map(parseMigrationFile).filter(Boolean);
const UP = 'supabase/migrations/0031_schema_migrations.sql';
const sql = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
    .replace(/--.*$/gm, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();

test('every migration file has a valid probe, and every probe has a file', () => {
  assert.ok(FILES.length >= 28);
  for (const f of FILES) {
    assert.ok(PROBES[f.version], `${f.file}: add a probe to lib/migration-ledger.mjs PROBES`);
    assert.deepEqual(probeErrors(PROBES[f.version]), [], f.file);
    assert.ok(existsSync(new URL(`${f.name}_down.sql`, DIR)), `${f.file}: missing ${f.name}_down.sql`);
  }
  for (const v of Object.keys(PROBES))
    assert.ok(
      FILES.some((f) => f.version === v),
      `probe ${v} has no migration file`,
    );
  assert.equal(new Set(FILES.map((f) => f.version)).size, FILES.length, 'duplicate migration number');
});

test('each probe names an object its own migration file mentions (the guard points at something real)', () => {
  for (const f of FILES) {
    const p = PROBES[f.version];
    const body = stripSqlComments(read(f.file)).toLowerCase();
    const needle = p.fn ?? p.policy ?? p.constraint ?? p.column ?? p.table;
    if (f.version === '0011') {
      assert.match(body, /create or replace view public\.market_latest/);
      continue;
    } // select * refresh
    if (p.kind === 'check') assert.match(body, new RegExp(`'${p.contains}'`), `${f.file} allows '${p.contains}'`);
    if (p.kind === 'revoked') {
      assert.match(body, /revoke update, delete, truncate on public\.edge_events/);
      continue;
    }
    assert.ok(body.includes(needle), `${f.file} does not mention its probe object ${needle}`);
  }
});

test('BACKFILLED = every file up to 0027, plus 0031 itself', () => {
  const want = FILES.filter((f) => f.version <= '0027' || f.version === LEDGER_MIGRATION).map((f) => f.version);
  assert.deepEqual([...BACKFILLED], want);
});

test('0031: ledger table, RLS on, no policies, client privileges revoked, service_role select only', () => {
  const up = sql(UP);
  assert.match(
    up,
    /create table if not exists public\.schema_migrations \( version text primary key, name text not null, applied_at timestamptz not null default now\(\), checksum text \);/,
  );
  assert.match(up, /alter table public\.schema_migrations enable row level security;/);
  assert.match(up, /revoke all on public\.schema_migrations from public, anon, authenticated;/);
  assert.match(up, /revoke all on public\.schema_migrations from service_role;/);
  assert.match(up, /grant select on public\.schema_migrations to service_role;/);
  assert.doesNotMatch(up, /create policy/);
  assert.doesNotMatch(up, /grant[^;]*(insert|update|delete|truncate|all)[^;]*schema_migrations/);
  assert.doesNotMatch(up, /\b(update|delete from|truncate|drop)\b/, 'no mutation of existing rows');
  assert.match(up, /notify pgrst, 'reload schema';/);
  assert.equal(EXPECTED.schema_migrations, EXPECTED.cron_lease, 'verify-grants: no client privilege on the ledger');
  const down = sql('supabase/migrations/0031_schema_migrations_down.sql');
  assert.match(down, /drop table if exists public\.schema_migrations;/);
});

test('0031 back-fill is exactly the generated statement: every row gated by its probe, current checksums', () => {
  const src = readFileSync(new URL(`../${UP}`, import.meta.url), 'utf8');
  const rows = FILES.filter((f) => BACKFILLED.includes(f.version)).map((f) => ({
    version: f.version,
    name: f.name,
    checksum: migrationChecksum(read(f.file)),
  }));
  assert.equal(rows.at(-1).version, '0031');
  assert.ok(src.includes(backfillSql(rows)), 'regenerate the back-fill (a back-filled file changed, or PROBES moved)');
  const stmts = splitStatements(src);
  assert.equal(stmts.filter((s) => /schema_migrations/.test(s) && /^insert/i.test(s)).length, 1, 'one back-fill insert');
  assert.match(stmts.at(-1), /^insert into public\.schema_migrations/, 'the back-fill is the last statement');
  assert.match(stmts.at(-1), /where v\.present\s+on conflict \(version\) do nothing;$/);
  for (const r of rows) assert.ok(stmts.at(-1).includes(probeSql(PROBES[r.version])), `row ${r.version} gated by its probe`);
});

test('probeSql: to_regclass / pg_proc / pg_constraint / pg_policies / has_table_privilege; rejects non-identifiers', () => {
  assert.equal(probeSql({ kind: 'table', table: 'markets' }), "to_regclass('public.markets') is not null");
  assert.match(
    probeSql({ kind: 'function', fn: 'opened_counts' }),
    /pg_proc f where f\.pronamespace = 'public'::regnamespace and f\.proname = 'opened_counts'/,
  );
  assert.match(probeSql(PROBES['0022']), /pg_get_constraintdef\(c\.oid\) like '%''deadline_cdf''%'/);
  assert.match(probeSql(PROBES['0019']), /not pg_catalog\.has_table_privilege\('service_role', to_regclass\('public\.edge_events'\), 'DELETE'\)/);
  assert.match(
    probeSql(PROBES['0014']),
    /pg_policies p where p\.schemaname = 'public' and p\.tablename = 'org_membership' and p\.policyname = 'orgmem_select_self'/,
  );
  assert.match(probeSql(PROBES['0011']), /attrelid = to_regclass\('public\.market_latest'\) and a\.attname = 'reliability_score'/);
  assert.throws(() => probeSql({ kind: 'table', table: "x'; drop table y; --" }), /not a plain identifier/);
  assert.throws(() => probeSql({ kind: 'nope' }), /unknown probe kind/);
});

test('checksum: comments and whitespace do not count; tokens and string contents do; ledger statements excluded', () => {
  const a = "create table t (a int); -- note\n/* block\n */ insert into x values ('a  b');";
  const b = "-- header changed\ncreate   table t(a int);\ninsert into x values ('a  b');   -- other";
  assert.equal(migrationChecksum(a), migrationChecksum(b));
  assert.notEqual(migrationChecksum(a), migrationChecksum(a.replace("'a  b'", "'a b'")), 'whitespace inside a literal counts');
  assert.notEqual(migrationChecksum(a), migrationChecksum(a.replace('int', 'bigint')));
  assert.equal(normalizeForChecksum("select '--not a comment';"), "select'--not a comment';");
  const withLedger = `${a}\n${ledgerInsertSql('0032', '0032_x', 'a'.repeat(64))}`;
  assert.equal(migrationChecksum(withLedger), migrationChecksum(a));
  assert.equal(migrationChecksum(`${a}\n${ledgerDeleteSql('0032')}`), migrationChecksum(a));
  assert.equal(migrationChecksum('/* a /* nested */ still */ select 1;'), migrationChecksum('select 1;'));
});

test('splitStatements respects literals and dollar quotes', () => {
  const s = "create function f() returns int language sql as $$ select 1; $$;\nselect ';';\ndo $x$ begin perform 1; end $x$;";
  assert.deepEqual(splitStatements(s).length, 3);
});

// ── the convention lint: every migration NOT back-filled by 0031 ───────────────────────────────────────────
test('ledger convention holds for every migration 0031 does not back-fill (0028–0030, ≥ 0032)', () => {
  const todo = FILES.filter((f) => !BACKFILLED.includes(f.version));
  for (const f of todo) {
    const downUrl = new URL(`${f.name}_down.sql`, DIR);
    const errs = lintLedgerConvention({
      version: f.version,
      name: f.name,
      upSql: read(f.file),
      downSql: existsSync(downUrl) ? readFileSync(downUrl, 'utf8') : null,
    });
    assert.deepEqual(
      errs,
      [],
      `${f.file}:\n${errs.join('\n')}\n(print the lines: node scripts/gates/verify-migrations.mjs --ledger-line supabase/migrations/${f.file})`,
    );
  }
});

test('lintLedgerConvention: passes the exact line; fails a missing, stale, misplaced or down-less ledger line', () => {
  const body = "create table if not exists public.t (id int primary key);\nnotify pgrst, 'reload schema';\n";
  const line = ledgerInsertSql('0032', '0032_t', migrationChecksum(body));
  const down = `drop table if exists public.t;\n${ledgerDeleteSql('0032')}\n`;
  assert.deepEqual(lintLedgerConvention({ version: '0032', name: '0032_t', upSql: `${body}${line}\n-- trailing comment\n`, downSql: down }), []);
  assert.match(lintLedgerConvention({ version: '0032', name: '0032_t', upSql: body, downSql: down }).join(), /must END with/);
  const stale = ledgerInsertSql('0032', '0032_t', 'b'.repeat(64));
  assert.match(lintLedgerConvention({ version: '0032', name: '0032_t', upSql: `${body}${stale}`, downSql: down }).join(), /must END with/);
  assert.match(lintLedgerConvention({ version: '0032', name: '0032_t', upSql: `${line}\n${body}`, downSql: down }).join(), /must END with/);
  assert.match(lintLedgerConvention({ version: '0032', name: '0032_t', upSql: `${body}${line}`, downSql: 'drop table t;' }).join(), /_down\.sql must END with/);
  assert.match(lintLedgerConvention({ version: '0032', name: '0032_t', upSql: `${body}${line}`, downSql: null }).join(), /missing/);
  // an edit to the body after the line was printed moves the checksum: the lint catches it
  assert.match(
    lintLedgerConvention({ version: '0032', name: '0032_t', upSql: `${body.replace('int', 'bigint')}${line}`, downSql: down }).join(),
    /must END with/,
  );
});

// ── the gate's pure core ───────────────────────────────────────────────────────────────────────────────────
const F = (v, n, c = 'c'.repeat(64)) => ({ version: v, name: `${v}_${n}`, checksum: c });
test('evaluateLedger: consistent → ok; drift, lying row, unrecorded apply, orphan row, pending → reported', () => {
  const files = [F('0001', 'phase2a'), F('0004', 'phase2_binary'), F('0017', 'edges'), F('0023', 'event_indexes')];
  const ledger = [
    { version: '0001', name: '0001_phase2a', checksum: 'c'.repeat(64) },
    { version: '0004', name: '0004_phase2_binary', checksum: 'c'.repeat(64) },
    { version: '0017', name: '0017_edges', checksum: 'c'.repeat(64) },
  ];
  const good = evaluateLedger({ files, ledger, probes: { '0001': true, '0004': null, '0017': true, '0023': false } });
  assert.deepEqual(good.failures, []);
  assert.equal(good.ok.length, 3);
  assert.equal(good.sqlOnly.length, 1);
  assert.deepEqual(good.pending, ['0023_event_indexes: not applied (no ledger row; probe function public.calibration_counts() absent)']);

  const bad = evaluateLedger({
    files,
    ledger: [{ ...ledger[0], checksum: 'd'.repeat(64) }, ledger[1], ledger[2], { version: '0099', name: '0099_x', checksum: null }],
    probes: { '0001': true, '0004': null, '0017': false, '0023': true },
  });
  assert.ok(bad.failures.some((f) => /0001_phase2a: checksum drift/.test(f)));
  assert.ok(bad.failures.some((f) => /0017_edges: ledger says applied but the probe is absent/.test(f)));
  assert.ok(bad.failures.some((f) => /0023_event_indexes: applied .* but no ledger row/.test(f)));
  assert.ok(bad.failures.some((f) => /0099 \(0099_x\): ledger row without a migration file/.test(f)));
  const noProbe = evaluateLedger({ files: [F('0777', 'x')], ledger: [], probes: {} });
  assert.match(noProbe.failures[0], /no probe/);
  const dup = evaluateLedger({ files: [files[0]], ledger: [ledger[0], ledger[0]], probes: { '0001': true } });
  assert.ok(dup.failures.some((f) => /duplicate ledger row/.test(f)));
});

test('classifyRestProbe: missing relation / column vs real errors', () => {
  assert.equal(classifyRestProbe({ error: null }), 'present');
  assert.equal(classifyRestProbe({ error: { code: 'PGRST205', message: 'Could not find the table' } }), 'missing');
  assert.equal(classifyRestProbe({ error: { code: '42703', message: 'column markets.x does not exist' } }), 'missing');
  assert.equal(classifyRestProbe({ error: { code: '42501', message: 'permission denied' } }), 'error');
  assert.equal(classifyRestProbe({ error: { code: '', message: 'fetch failed' } }), 'error');
});

test('scripts/gates/verify-migrations.mjs is read-only: operatorClients read mode, no rpc, no writes, D19 recipe', () => {
  const src = readFileSync(new URL('../scripts/gates/verify-migrations.mjs', import.meta.url), 'utf8');
  assert.match(src, /operatorClients\(argv, \{ label: 'verify-migrations' \}\)/);
  assert.doesNotMatch(src, /createClient\(|\.rpc\(|\.(insert|update|upsert|delete)\(/);
  assert.match(src, /0031_schema_migrations\.sql/);
  assert.match(src, /process\.exit\(2\)/);
});
