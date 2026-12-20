// lib/verify-grants-checks.mjs — the pure half of scripts/gates/verify-grants.mjs.
//
// EXPECTED lists, for every relation in schema public, the privileges each client role must hold —
// no more, no fewer. A table-level privilege is 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE'; a column
// privilege held without the table-level one is 'UPDATE(col)' (likewise SELECT/INSERT), matching the
// rows public.grants_report() returns (migration 0025). A role missing from an entry holds nothing.
// A new relation must be added here, or the gate fails on it.

export const CLIENT_ROLES = Object.freeze(['anon', 'authenticated']);
export const TABLE_PRIVILEGES = Object.freeze(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);

const none = Object.freeze({});

/** @type {Readonly<Record<string, Readonly<Partial<Record<'anon'|'authenticated', readonly string[]>>>>>} */
export const EXPECTED = Object.freeze({
  // service-role-only data
  markets: none,
  market_snapshots: none,
  market_latest: none,
  market_history: none,
  allowed_emails: none,
  invite_codes: none,
  cron_runs: none,
  edges_current: none,
  edge_events: none,
  scan_universe: none,
  edge_anchors: none,
  scan_universe_chunks: none,
  scan_universe_cal: none, // 0030, service role only
  calibration_markets: none,
  calibration_samples: none,
  calibration_bins: none,
  calibration_current: none,
  calibration_events: none,
  calibration_anchors: none,
  calibration_bin_flips: none, // 0032, service role select + insert only
  signal_scores: none,
  signal_score_display: none, // table (0024), service role only
  edges_list: none, // view (0023), service role only
  calibration_list: none, // view (0023), service role only
  cron_heartbeat: none, // 0026, service role only
  cron_lease: none, // 0026, service role only
  schema_migrations: none, // 0031 migration ledger, service role select only
  // user data (rows narrowed by RLS)
  organizations: { authenticated: ['SELECT'] },
  profiles: { authenticated: ['SELECT', 'UPDATE(display_name)'] },
  org_membership: { authenticated: ['SELECT', 'DELETE', 'UPDATE(status)'] },
  personal_watchlist: { authenticated: ['SELECT', 'INSERT', 'DELETE'] },
  org_watchlist: { authenticated: ['SELECT', 'INSERT', 'DELETE'] },
  my_visible_watchlist: { authenticated: ['SELECT'] },
  org_join_codes: { authenticated: ['SELECT'] },
  // 0033 alerts: own rows only (RLS user_id = auth.uid()); rules editable only in enabled + params, alerts only in read_at
  alert_rules: { authenticated: ['SELECT', 'INSERT', 'DELETE', 'UPDATE(enabled)', 'UPDATE(params)'] },
  alert_outbox: { authenticated: ['SELECT', 'UPDATE(read_at)'] },
});

const COLUMN_PRIV_RE = /^(SELECT|INSERT|UPDATE)\([^()]+\)$/;
const sortStr = (a) => [...a].sort();

/**
 * Compare grants_report() rows with an expectation table. Pure.
 * @param {unknown} rows  [{ table_name, role, privilege, granted }]
 * @param {typeof EXPECTED} [expected]
 * @returns {{ failures: string[], checked: number }}  checked = (relation, role) pairs compared
 */
export function evaluateGrants(rows, expected = EXPECTED) {
  const failures = [];
  if (!Array.isArray(rows)) return { failures: ['grants_report returned a non-array'], checked: 0 };
  if (rows.length === 0) return { failures: ['grants_report returned no rows'], checked: 0 };

  /** table -> role -> { granted: Set, seenTable: Set } */
  const actual = new Map();
  for (const r of rows) {
    const ok = r && typeof r.table_name === 'string' && typeof r.role === 'string' && typeof r.privilege === 'string' && typeof r.granted === 'boolean';
    if (!ok) {
      failures.push(`malformed row: ${JSON.stringify(r)}`);
      continue;
    }
    if (!CLIENT_ROLES.includes(r.role)) {
      failures.push(`unexpected role "${r.role}" on ${r.table_name}`);
      continue;
    }
    const isTable = TABLE_PRIVILEGES.includes(r.privilege);
    if (!isTable && !COLUMN_PRIV_RE.test(r.privilege)) {
      failures.push(`unexpected privilege "${r.privilege}" on ${r.table_name}`);
      continue;
    }
    if (!actual.has(r.table_name)) actual.set(r.table_name, new Map());
    const byRole = actual.get(r.table_name);
    if (!byRole.has(r.role)) byRole.set(r.role, { granted: new Set(), seenTable: new Set() });
    const slot = byRole.get(r.role);
    if (isTable) slot.seenTable.add(r.privilege);
    if (r.granted) slot.granted.add(r.privilege);
  }

  for (const t of sortStr(actual.keys())) {
    if (!Object.hasOwn(expected, t)) failures.push(`public.${t}: not in the expectation table (add it to EXPECTED in lib/verify-grants-checks.mjs)`);
  }

  let checked = 0;
  for (const t of sortStr(Object.keys(expected))) {
    const byRole = actual.get(t);
    if (!byRole) {
      failures.push(`public.${t}: expected but not reported (relation missing?)`);
      continue;
    }
    for (const role of CLIENT_ROLES) {
      const slot = byRole.get(role) ?? { granted: new Set(), seenTable: new Set() };
      const missingRows = TABLE_PRIVILEGES.filter((p) => !slot.seenTable.has(p));
      if (missingRows.length) failures.push(`public.${t} ${role}: report lacks rows for ${missingRows.join(', ')}`);
      const want = new Set(expected[t][role] ?? []);
      const extra = sortStr([...slot.granted].filter((p) => !want.has(p)));
      const lacking = sortStr([...want].filter((p) => !slot.granted.has(p)));
      if (extra.length) failures.push(`public.${t} ${role}: unexpected ${extra.join(', ')}`);
      if (lacking.length) failures.push(`public.${t} ${role}: missing ${lacking.join(', ')}`);
      checked++;
    }
  }
  return { failures, checked };
}

/**
 * Classify the rpc('grants_report') error. 'missing' = the function is not deployed (PostgREST
 * PGRST202 / HTTP 404 / Postgres 42883) → not-run with a recipe; anything else is a real failure.
 * @param {{ error?: { code?: string, message?: string } | null, status?: number }} r
 * @returns {'ok' | 'missing' | 'error'}
 */
export function classifyReportCall({ error, status }) {
  if (!error) return 'ok';
  if (error.code === 'PGRST202' || error.code === '42883') return 'missing';
  if (status === 404 && /grants_report/i.test(error.message ?? '')) return 'missing';
  return 'error';
}
