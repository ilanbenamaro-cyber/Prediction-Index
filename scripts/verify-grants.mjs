// scripts/verify-grants.mjs — READ-ONLY gate: the client roles (anon, authenticated) hold exactly the
// expected privileges on every relation in schema public.
//
//   node --env-file=.env.local scripts/verify-grants.mjs   # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
//   node scripts/verify-grants.mjs --prod                  # prod (.env.prod: PROD_SUPABASE_URL,
//                                                          #   PROD_SUPABASE_SERVICE_ROLE_KEY, PROD_PUBLIC_APP_URL)
//
// Calls public.grants_report() (migration 0025; service-role only, stable, no writes) and compares every
// (relation, role) pair with EXPECTED in lib/verify-grants-checks.mjs: select/insert/update/delete via
// has_table_privilege, plus any column-level privilege held without the table-level one. A relation
// that is reported but not expected, or expected but not reported, is a failure.
// The only request this script makes is that one rpc call, on dev and prod alike.
// Exit (D19): 0 pass · 1 fail · 2 not run (env missing / 0025 not applied) + recipe.

import { createClient } from '@supabase/supabase-js';
import { pathToFileURL } from 'node:url';
import { resolveTarget } from './operator-env.mjs';
import { evaluateGrants, classifyReportCall, EXPECTED } from '../lib/verify-grants-checks.mjs';

const ROW_CAP = 1000; // PostgREST max-rows on Supabase; a full page could be a truncated report

async function main() {
  const { url, serviceKey, banner } = resolveTarget(process.argv.slice(2)); // exits 2 on missing env
  console.log(`[grants] ${banner}`);
  const sr = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const { data, error, status } = await sr.rpc('grants_report');
  const kind = classifyReportCall({ error, status });
  if (kind === 'missing') {
    console.error('[grants] NOT RUN: public.grants_report() is not deployed on this project.\n'
      + '  recipe: apply supabase/migrations/0025_harden_grants.sql in the Supabase SQL editor for this project, then re-run.');
    process.exit(2);
  }
  if (kind === 'error') {
    console.error(`[grants] FAIL: grants_report: HTTP ${status ?? '?'} ${error.code ?? ''} ${error.message} (url ${url})`);
    process.exit(1);
  }
  if (Array.isArray(data) && data.length >= ROW_CAP) {
    console.error(`[grants] FAIL: grants_report returned ${data.length} rows (>= ${ROW_CAP}); the report may be truncated`);
    process.exit(1);
  }

  const { failures, checked } = evaluateGrants(data);
  const expectedPairs = Object.keys(EXPECTED).length * 2;
  console.log(`[grants] ${Array.isArray(data) ? data.length : 0} report rows · ${checked}/${expectedPairs} (relation, role) pairs compared`);
  for (const f of failures) console.log(`  FAIL ${f}`);
  if (failures.length || checked !== expectedPairs) {
    console.error(`[grants] FAIL: ${failures.length} mismatch(es)`);
    process.exit(1);
  }
  console.log(`[grants] PASS: anon and authenticated hold exactly the expected privileges on all ${Object.keys(EXPECTED).length} relations`);
  process.exit(0);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`[grants] FAIL: ${e?.stack ?? e}`); process.exit(1); });
}
