// scripts/gates/verify-migrations.mjs — READ-ONLY gate: migration files vs the ledger (public.schema_migrations, 0031)
// vs one existence probe per migration (lib/migration-ledger.mjs PROBES).
//
//   node --env-file=.env.local scripts/gates/verify-migrations.mjs   # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
//   node scripts/gates/verify-migrations.mjs --prod                  # prod (.env.prod)
//   node scripts/gates/verify-migrations.mjs --ledger-line supabase/migrations/NNNN_name.sql   # print the convention
//                                                              #   lines for a new migration (no network)
//
// Reads: the ledger (select), one `select … limit 0` per table/view/column probe, and ONE GET of the service-role
// OpenAPI document for function probes (an rpc call would EXECUTE the function; acquire_lease writes). The client
// and the transport are read-only by construction (scripts/operator-env.mjs → lib/read-only-client.mjs).
// Constraint, policy and privilege probes are SQL-only (0031 evaluated them at back-fill time); they are listed.
// FAIL when: a ledger row has no file, a checksum drifted (file changed after apply), a recorded migration's probe
// is absent, an applied migration (probe present) has no row, a file has no probe, or a migration is not applied
// (PENDING — the project is behind the repo).
// Exit (D19): 0 all consistent · 1 failure or pending · 2 not run (env missing / 0031 not applied) + recipe.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  parseMigrationFile,
  migrationChecksum,
  ledgerInsertSql,
  ledgerDeleteSql,
  PROBES,
  probeVisibleToRest,
  probeLabel,
  evaluateLedger,
  LEDGER_TABLE,
} from '../../lib/migration-ledger.mjs';

const DIR = 'supabase/migrations';
const ROW_CAP = 1000;

/** Classify a `select … limit 0` probe. 'missing' = relation or column absent; anything else is a real error. */
export function classifyRestProbe({ error }) {
  if (!error) return 'present';
  if (
    ['PGRST205', '42P01', '42703', 'PGRST204'].includes(error.code) ||
    /does not exist|could not find the table|could not find the .* column/i.test(error.message ?? '')
  )
    return 'missing';
  return 'error';
}

/** Read every non-down migration file with its checksum. */
export function readMigrationFiles(dir = DIR) {
  return readdirSync(dir)
    .sort()
    .map(parseMigrationFile)
    .filter(Boolean)
    .map((f) => ({ ...f, checksum: migrationChecksum(readFileSync(`${dir}/${f.file}`, 'utf8')) }));
}

function ledgerLine(path) {
  const base = path.split('/').pop();
  const f = parseMigrationFile(base);
  if (!f || !existsSync(path)) {
    console.error(`[migrations] --ledger-line: not a migration file: ${path}`);
    process.exit(2);
  }
  const sum = migrationChecksum(readFileSync(path, 'utf8'));
  console.log(`-- last statement of ${f.file}:\n${ledgerInsertSql(f.version, f.name, sum)}\n`);
  console.log(`-- last statement of ${f.name}_down.sql:\n${ledgerDeleteSql(f.version)}`);
  process.exit(0);
}

async function main() {
  const argv = process.argv.slice(2);
  const li = argv.indexOf('--ledger-line');
  if (li >= 0) return ledgerLine(argv[li + 1] ?? '');

  const { operatorClients } = await import('../operator-env.mjs');
  const { url, banner, sr, restGet } = operatorClients(argv, { label: 'verify-migrations' }); // read-only; exits 2 on missing env
  console.log(`[migrations] ${banner}`);
  const files = readMigrationFiles();

  // function probes: one OpenAPI read
  const fnProbes = files.filter((f) => PROBES[f.version]?.kind === 'function');
  let rpcPaths = null;
  if (fnProbes.length) {
    const res = await restGet('/');
    if (!res.ok) {
      console.error(`[migrations] FAIL: OpenAPI read HTTP ${res.status} (url ${url})`);
      process.exit(1);
    }
    const doc = await res.json();
    rpcPaths = new Set(Object.keys(doc?.paths ?? {}));
    if (![...rpcPaths].some((p) => p.startsWith('/rpc/'))) {
      console.error('[migrations] FAIL: OpenAPI document lists no /rpc/ paths (wrong key or schema?)');
      process.exit(1);
    }
  }

  // table / view / column probes
  /** @type {Record<string, boolean>} */
  const probes = {};
  const probeErrors = [];
  for (const f of files) {
    const p = PROBES[f.version];
    if (!p || !probeVisibleToRest(p)) {
      probes[f.version] = null;
      continue;
    }
    if (p.kind === 'function') {
      probes[f.version] = rpcPaths.has(`/rpc/${p.fn}`);
      continue;
    }
    const r = await sr
      .from(p.table)
      .select(p.kind === 'column' ? p.column : '*')
      .limit(0);
    const k = classifyRestProbe(r);
    if (k === 'error') probeErrors.push(`${f.name}: ${probeLabel(p)}: ${r.error.code ?? ''} ${r.error.message}`);
    probes[f.version] = k === 'present';
  }
  if (probeErrors.length) {
    for (const e of probeErrors) console.log(`  FAIL ${e}`);
    console.error(`[migrations] FAIL: ${probeErrors.length} probe error(s) (url ${url})`);
    process.exit(1);
  }

  // ledger
  const led = await sr
    .from(LEDGER_TABLE)
    .select('version, name, checksum, applied_at')
    .order('version')
    .range(0, ROW_CAP - 1);
  const lk = classifyRestProbe(led);
  if (lk === 'missing') {
    // preview: what 0031's back-fill would record here, for the PostgREST-visible probes (SQL-only ones: on apply)
    for (const f of files) {
      const v = probes[f.version];
      console.log(`  ${v === null ? 'sql ' : v ? 'yes ' : 'no  '} ${f.name}: ${probeLabel(PROBES[f.version] ?? {})}`);
    }
    console.error(
      `[migrations] NOT RUN: public.${LEDGER_TABLE} is not deployed on this project (0031 not applied).\n` +
        '  recipe: apply supabase/migrations/0031_schema_migrations.sql in the Supabase SQL editor for this project, then re-run.',
    );
    process.exit(2);
  }
  if (lk === 'error') {
    console.error(`[migrations] FAIL: ledger read: ${led.error.code ?? ''} ${led.error.message} (url ${url})`);
    process.exit(1);
  }
  if (led.data.length >= ROW_CAP) {
    console.error(`[migrations] FAIL: ${led.data.length} ledger rows (>= ${ROW_CAP}); paging needed`);
    process.exit(1);
  }

  const { ok, failures, pending, sqlOnly } = evaluateLedger({ files, ledger: led.data, probes });
  for (const s of ok) console.log(`  ok   ${s}`);
  for (const s of sqlOnly) console.log(`  note ${s}`);
  for (const s of pending) console.log(`  PENDING ${s}`);
  for (const s of failures) console.log(`  FAIL ${s}`);
  const restChecked = Object.values(probes).filter((v) => v !== null).length;
  const summary = `${files.length} files, ${led.data.length} ledger rows, ${restChecked} PostgREST probes, ${sqlOnly.length} SQL-only`;
  if (failures.length || pending.length) {
    console.error(`[migrations] FAIL (${failures.length} failure(s), ${pending.length} pending; ${summary})`);
    if (pending.length)
      console.error(
        '  recipe (pending): apply each pending file in order in the SQL editor. Files 0001–0027 predate the ledger: ' +
          'after applying any of them, re-apply 0031_schema_migrations.sql (idempotent; its back-fill records what is now present).',
      );
    process.exit(1);
  }
  console.log(`[migrations] PASS (${summary})`);
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`[migrations] FAIL: ${e?.stack ?? e}`);
    process.exit(1);
  });
}
