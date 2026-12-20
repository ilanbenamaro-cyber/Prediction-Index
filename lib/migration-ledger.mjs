// lib/migration-ledger.mjs — the pure half of the migration ledger (migration 0031, scripts/gates/verify-migrations.mjs).
//
// public.schema_migrations(version, name, applied_at, checksum) records which supabase/migrations/NNNN_*.sql
// files a project has applied (CQ P2-8). Three sources are compared by the gate:
//   files   — supabase/migrations/NNNN_<name>.sql (not *_down.sql), the repo's truth;
//   ledger  — the rows in public.schema_migrations;
//   probes  — PROBES below: for each migration, ONE cheap existence check of an object it creates. The same
//             entry renders as SQL (probeSql: to_regclass / pg_proc / pg_constraint / pg_policies /
//             has_table_privilege) for 0031's back-fill, and as a PostgREST check (select limit 0 on a table,
//             view or column; an /rpc/<fn> path in the service-role OpenAPI document for a function) for the gate.
//             Constraint, policy, privilege and index probes are SQL-only (PostgREST cannot see them): the gate says so.
// checksum — sha256 of the file with comments and ALL whitespace removed (outside string literals and quoted
//             identifiers) and with every `insert into schema_migrations …;` / `delete from schema_migrations …;`
//             statement removed (a migration carries its own checksum, so that statement cannot be part of it).
//             Comment-only and formatting-only edits therefore keep the checksum; any token change moves it.
// Convention (every migration NOT back-filled by 0031, i.e. 0028–0030 and ≥ 0032): its LAST statement is
// ledgerInsertSql(version, name, checksum); its _down.sql's last statement is ledgerDeleteSql(version).
// Print both with `node scripts/gates/verify-migrations.mjs --ledger-line <file>`.

import { createHash } from 'node:crypto';

export const LEDGER_TABLE = 'schema_migrations';
export const LEDGER_MIGRATION = '0031';

/** Migrations whose ledger rows 0031 back-fills (each only if its probe holds at apply time). */
export const BACKFILLED = Object.freeze([
  '0001',
  '0002',
  '0003',
  '0004',
  '0005',
  '0006',
  '0007',
  '0008',
  '0009',
  '0010',
  '0011',
  '0012',
  '0013',
  '0014',
  '0015',
  '0016',
  '0017',
  '0018',
  '0019',
  '0020',
  '0021',
  '0022',
  '0023',
  '0024',
  '0025',
  '0026',
  '0027',
  '0031',
]);

/**
 * One probe per migration: an object the migration creates (or, for 0019, a privilege it removes).
 * kind: table (table or view) · column · function · check (constraint def contains a literal) · policy · revoked · index.
 * A later migration that drops a probe object must move that probe here, or the gate fails (D20: loud).
 */
export const PROBES = Object.freeze({
  '0001': { kind: 'table', table: 'markets' },
  '0002': { kind: 'table', table: 'organizations' },
  '0003': { kind: 'function', fn: 'hook_restrict_signup_to_allowlist' },
  '0004': { kind: 'check', table: 'markets', constraint: 'markets_kind_check', contains: 'binary' },
  '0005': { kind: 'check', table: 'markets', constraint: 'markets_kind_check', contains: 'directional_touch' },
  '0006': { kind: 'table', table: 'market_history' },
  '0007': { kind: 'check', table: 'markets', constraint: 'markets_kind_check', contains: 'categorical' },
  '0008': { kind: 'column', table: 'markets', column: 'backfill_status' },
  '0009': { kind: 'column', table: 'market_history', column: 'snapshot_hour' },
  '0010': { kind: 'column', table: 'market_snapshots', column: 'reliability_score' },
  '0011': { kind: 'column', table: 'market_latest', column: 'reliability_score' },
  '0012': { kind: 'table', table: 'invite_codes' },
  '0013': { kind: 'function', fn: 'rotate_org_join_code' },
  '0014': { kind: 'policy', table: 'org_membership', policy: 'orgmem_select_self' },
  '0015': { kind: 'table', table: 'cron_runs' },
  '0016': { kind: 'column', table: 'cron_runs', column: 'status' },
  '0017': { kind: 'table', table: 'edges_current' },
  '0018': { kind: 'table', table: 'scan_universe_chunks' },
  '0019': { kind: 'revoked', table: 'edge_events', role: 'service_role', privilege: 'DELETE' },
  '0020': { kind: 'table', table: 'calibration_samples' },
  '0021': { kind: 'table', table: 'signal_scores' },
  '0022': { kind: 'check', table: 'markets', constraint: 'markets_kind_check', contains: 'deadline_cdf' },
  '0023': { kind: 'function', fn: 'calibration_counts' },
  '0024': { kind: 'table', table: 'signal_score_display' },
  '0025': { kind: 'function', fn: 'grants_report' },
  '0026': { kind: 'table', table: 'cron_heartbeat' },
  '0027': { kind: 'function', fn: 'opened_counts' },
  '0028': { kind: 'column', table: 'edges_current', column: 'absent_scans' },
  '0029': { kind: 'function', fn: 'log_scan' },
  '0030': { kind: 'table', table: 'scan_universe_cal' },
  '0031': { kind: 'table', table: 'schema_migrations' },
  '0032': { kind: 'function', fn: 'calibration_aggregates_v2' },
  '0033': { kind: 'table', table: 'alert_outbox' },
  '0034': { kind: 'index', table: 'edge_events', index: 'edge_events_counted_idx' },
});

const IDENT = /^[a-z_][a-z0-9_]*$/;
const LITERAL = /^[a-z_][a-z0-9_]*$/;
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'];

/** Validate a probe entry (identifiers only — they are interpolated into SQL). Returns error strings. */
export function probeErrors(p) {
  const errs = [];
  const id = (v, what) => {
    if (typeof v !== 'string' || !IDENT.test(v)) errs.push(`${what} "${v}" is not a plain identifier`);
  };
  if (!p || typeof p !== 'object') return ['probe missing'];
  switch (p.kind) {
    case 'table':
      id(p.table, 'table');
      break;
    case 'column':
      id(p.table, 'table');
      id(p.column, 'column');
      break;
    case 'function':
      id(p.fn, 'function');
      break;
    case 'check':
      id(p.table, 'table');
      id(p.constraint, 'constraint');
      if (!LITERAL.test(p.contains ?? '')) errs.push(`contains "${p.contains}" is not a plain literal`);
      break;
    case 'policy':
      id(p.table, 'table');
      id(p.policy, 'policy');
      break;
    case 'revoked':
      id(p.table, 'table');
      id(p.role, 'role');
      if (!PRIVS.includes(p.privilege)) errs.push(`privilege "${p.privilege}"`);
      break;
    case 'index':
      id(p.table, 'table');
      id(p.index, 'index');
      break;
    default:
      errs.push(`unknown probe kind "${p.kind}"`);
  }
  return errs;
}

/** The probe as a SQL boolean expression (schema public). Throws on an invalid probe. */
export function probeSql(p) {
  const errs = probeErrors(p);
  if (errs.length) throw new Error(`probeSql: ${errs.join('; ')}`);
  const rel = (t) => `to_regclass('public.${t}')`;
  switch (p.kind) {
    case 'table':
      return `${rel(p.table)} is not null`;
    case 'column':
      return `exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = ${rel(p.table)} and a.attname = '${p.column}' and a.attnum > 0 and not a.attisdropped)`;
    case 'function':
      return `exists (select 1 from pg_catalog.pg_proc f where f.pronamespace = 'public'::regnamespace and f.proname = '${p.fn}')`;
    case 'check':
      return `exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = ${rel(p.table)} and c.conname = '${p.constraint}' and pg_catalog.pg_get_constraintdef(c.oid) like '%''${p.contains}''%')`;
    case 'policy':
      return `exists (select 1 from pg_catalog.pg_policies p where p.schemaname = 'public' and p.tablename = '${p.table}' and p.policyname = '${p.policy}')`;
    case 'revoked':
      return `(${rel(p.table)} is not null and not pg_catalog.has_table_privilege('${p.role}', ${rel(p.table)}, '${p.privilege}'))`;
    case 'index':
      return `exists (select 1 from pg_catalog.pg_indexes i where i.schemaname = 'public' and i.tablename = '${p.table}' and i.indexname = '${p.index}')`;
    default:
      throw new Error('unreachable');
  }
}

/** True when PostgREST can check this probe (tables, views, columns, functions). */
export const probeVisibleToRest = (p) => ['table', 'column', 'function'].includes(p?.kind);

/** Human label for a probe. */
export function probeLabel(p) {
  switch (p?.kind) {
    case 'table':
      return `relation public.${p.table}`;
    case 'column':
      return `column public.${p.table}.${p.column}`;
    case 'function':
      return `function public.${p.fn}()`;
    case 'check':
      return `check ${p.constraint} on public.${p.table} allows '${p.contains}'`;
    case 'policy':
      return `policy ${p.policy} on public.${p.table}`;
    case 'revoked':
      return `${p.role} lacks ${p.privilege} on public.${p.table}`;
    case 'index':
      return `index ${p.index} on public.${p.table}`;
    default:
      return '?';
  }
}

// ── files ────────────────────────────────────────────────────────────────────────────────────────────────

const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

/** Parse a migration filename. Down files and non-migrations → null. */
export function parseMigrationFile(file) {
  const m = FILE_RE.exec(file);
  if (!m || m[2].endsWith('_down')) return null;
  return { version: m[1], name: `${m[1]}_${m[2]}`, file };
}

/**
 * Remove SQL comments (`-- …` to end of line, `/* … *\/`, nested) outside single-quoted literals and
 * double-quoted identifiers. Dollar-quoted bodies are scanned as code (their comments are comments too). Pure.
 */
export function stripSqlComments(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i],
      d = sql[i + 1];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === c && sql[j + 1] === c) {
          j += 2;
          continue;
        }
        if (sql[j] === c) break;
        j++;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else if (c === '-' && d === '-') {
      while (i < n && sql[i] !== '\n') i++;
    } else if (c === '/' && d === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else i++;
      }
      out += ' ';
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Remove all whitespace outside single-quoted literals and double-quoted identifiers. Pure. */
export function stripSqlWhitespace(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === c && sql[j + 1] === c) {
          j += 2;
          continue;
        }
        if (sql[j] === c) break;
        j++;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else {
      if (!/\s/.test(c)) out += c;
      i++;
    }
  }
  return out;
}

const LEDGER_STMT = /\b(insert\s+into|delete\s+from)\s+(public\s*\.\s*)?schema_migrations\b[^;]*;/gi;

/** The normalized text the checksum is taken over (comments, whitespace and ledger statements removed). */
export function normalizeForChecksum(sql) {
  return stripSqlWhitespace(stripSqlComments(sql).replace(LEDGER_STMT, ' '));
}

/** sha256 hex of normalizeForChecksum(sql). */
export const migrationChecksum = (sql) => createHash('sha256').update(normalizeForChecksum(sql)).digest('hex');

// ── SQL renderers (0031's back-fill and the convention lines) ───────────────────────────────────────────────

/** The convention line every non-back-filled migration ends with. */
export function ledgerInsertSql(version, name, checksum) {
  if (!/^\d{4}$/.test(version) || !new RegExp(`^${version}_[a-z0-9_]+$`).test(name) || !/^[0-9a-f]{64}$/.test(checksum ?? '')) {
    throw new Error(`ledgerInsertSql: bad args (${version}, ${name})`);
  }
  return `insert into public.schema_migrations (version, name, checksum) values ('${version}', '${name}', '${checksum}') on conflict (version) do nothing;`;
}

/** The convention line every non-back-filled migration's _down.sql ends with. */
export function ledgerDeleteSql(version) {
  if (!/^\d{4}$/.test(version)) throw new Error('ledgerDeleteSql: bad version');
  return `delete from public.schema_migrations where version = '${version}';`;
}

/**
 * 0031's back-fill: ONE insert … select over a values list, each row kept only if its probe holds right now
 * (so the ledger never claims a migration whose object is absent). `rows` = [{ version, name, checksum }].
 */
export function backfillSql(rows) {
  const lines = rows.map((r, i) => {
    const p = PROBES[r.version];
    if (!p) throw new Error(`backfillSql: no probe for ${r.version}`);
    if (!/^[0-9a-f]{64}$/.test(r.checksum ?? '')) throw new Error(`backfillSql: bad checksum for ${r.version}`);
    if (!new RegExp(`^${r.version}_[a-z0-9_]+$`).test(r.name ?? '')) throw new Error(`backfillSql: bad name for ${r.version}`);
    return `  ('${r.version}', '${r.name}', '${r.checksum}', ${probeSql(p)})${i === rows.length - 1 ? '' : ','}`;
  });
  return [
    'insert into public.schema_migrations (version, name, checksum)',
    'select v.version, v.name, v.checksum',
    'from (values',
    ...lines,
    ') as v(version, name, checksum, present)',
    'where v.present',
    'on conflict (version) do nothing;',
  ].join('\n');
}

/** Split normalized-comment SQL into statements (top level, outside literals and dollar quotes). */
export function splitStatements(sql) {
  const s = stripSqlComments(sql);
  const out = [];
  let cur = '',
    i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n) {
        if (s[j] === c && s[j + 1] === c) {
          j += 2;
          continue;
        }
        if (s[j] === c) break;
        j++;
      }
      cur += s.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i));
      if (m) {
        const end = s.indexOf(m[0], i + m[0].length);
        const stop = end < 0 ? n : end + m[0].length;
        cur += s.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (c === ';') {
      if (cur.trim()) out.push(`${cur.trim()};`);
      cur = '';
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const squash = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Lint the ledger convention for one migration NOT covered by the 0031 back-fill: its last statement is exactly
 * ledgerInsertSql(version, name, checksum) with the file's own checksum; its down file's last statement is
 * ledgerDeleteSql(version). Returns error strings (empty = ok). Pure.
 */
export function lintLedgerConvention({ version, name, upSql, downSql }) {
  const errs = [];
  const up = splitStatements(upSql);
  const want = ledgerInsertSql(version, name, migrationChecksum(upSql));
  if (!up.length) errs.push(`${name}.sql is empty`);
  else if (squash(up.at(-1)) !== squash(want)) errs.push(`${name}.sql must END with:\n    ${want}\n  last statement is:\n    ${up.at(-1).slice(0, 300)}`);
  if (up.slice(0, -1).some((st) => /schema_migrations/i.test(st) && /^insert/i.test(st.trim())))
    errs.push(`${name}.sql inserts into schema_migrations before its last statement`);
  if (downSql == null) errs.push(`${name}_down.sql is missing`);
  else {
    const down = splitStatements(downSql);
    const wantDown = ledgerDeleteSql(version);
    if (!down.length || squash(down.at(-1)) !== squash(wantDown)) errs.push(`${name}_down.sql must END with: ${wantDown}`);
  }
  return errs;
}

// ── evaluation (the gate's pure core) ────────────────────────────────────────────────────────────────────

/**
 * Compare files, ledger rows and probe results. Pure.
 * @param {{ files: {version:string,name:string,checksum:string}[],
 *           ledger: {version:string,name:string,checksum:string|null,applied_at?:string}[],
 *           probes: Record<string, boolean | null> }} a   probes[v] = true/false from PostgREST, null = SQL-only
 * @returns {{ ok: string[], failures: string[], pending: string[], sqlOnly: string[] }}
 */
export function evaluateLedger({ files, ledger, probes }) {
  const ok = [],
    failures = [],
    pending = [],
    sqlOnly = [];
  const byFile = new Map(files.map((f) => [f.version, f]));
  const byRow = new Map();
  for (const r of ledger) {
    if (byRow.has(r.version)) failures.push(`${r.version}: duplicate ledger row`);
    byRow.set(r.version, r);
  }
  for (const r of ledger) {
    if (!byFile.has(r.version)) failures.push(`${r.version} (${r.name}): ledger row without a migration file`);
  }
  const seen = new Set();
  for (const v of [...byFile.keys()].sort()) {
    if (seen.has(v)) continue;
    seen.add(v);
    const f = byFile.get(v);
    const row = byRow.get(v);
    const p = PROBES[v];
    const probe = probes[v];
    if (!p) {
      failures.push(`${f.name}: no probe in lib/migration-ledger.mjs PROBES (add one)`);
      continue;
    }
    if (probe === null || probe === undefined) sqlOnly.push(`${f.name}: ${probeLabel(p)} (SQL-only probe; ledger row is the evidence)`);
    if (row) {
      if (row.name !== f.name) failures.push(`${f.name}: ledger name "${row.name}" differs from the file`);
      if (row.checksum && row.checksum !== f.checksum)
        failures.push(
          `${f.name}: checksum drift (ledger ${row.checksum.slice(0, 12)}…, file ${f.checksum.slice(0, 12)}…): the file changed after it was applied`,
        );
      if (!row.checksum) failures.push(`${f.name}: ledger row has no checksum`);
      if (probe === false) failures.push(`${f.name}: ledger says applied but the probe is absent (${probeLabel(p)})`);
      if (!failures.some((x) => x.startsWith(`${f.name}:`))) ok.push(`${f.name}: recorded${probe === true ? ` · probe ${probeLabel(p)}` : ''}`);
    } else if (probe === true) {
      failures.push(`${f.name}: applied (probe ${probeLabel(p)} present) but no ledger row`);
    } else {
      pending.push(`${f.name}: not applied (no ledger row${probe === false ? `; probe ${probeLabel(p)} absent` : ''})`);
    }
  }
  return { ok, failures, pending, sqlOnly };
}
