// scripts/gates/verify-plausibility.mjs — the plausibility monitor gate (READ-ONLY).
//
// Loads markets, market_latest, market_history, cron_runs and both watchlists, then runs the
// approved rules R1–R16 (lib/plausibility.mjs; notes/2026-12-plausibility-monitor-rules-review.md; R16 = PR 1.6).
// Prod also reads the latest calibration_bins.built_at and the newest calibration_markets.processed_at (R16).
// SELECTs only — no insert/update/delete/rpc anywhere in this file; the client is read-only by construction
// (lib/read-only-client.mjs: client + transport guard).
//
//   node scripts/gates/verify-plausibility.mjs --prod    # prod (.env.prod): all rules
//   node scripts/gates/verify-plausibility.mjs           # dev (.env.local): pipeline rules R1–R6 and R16 skipped (no cron on dev)
//   add --json for machine-readable findings.
//
// Exit (D19 gate contract): 0 = no RED finding · 1 = at least one RED · 2 = not run (env missing / query failed).

import { createClient } from '@supabase/supabase-js';
import { createReadOnlyClient } from '../../lib/read-only-client.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { evaluatePlausibility, T } from '../../lib/plausibility.mjs';

const PROD = process.argv.includes('--prod');
const JSON_OUT = process.argv.includes('--json');
const notRun = (msg) => {
  console.error(`[plausibility] NOT RUN: ${msg}\n  recipe: run from the repo root with .env.local (dev) or .env.prod (--prod) present.`);
  process.exit(2);
};

function parseEnv(file) {
  if (!existsSync(file)) notRun(`missing ${file}`);
  return Object.fromEntries(readFileSync(file, 'utf8').split('\n')
    .map((l) => l.trim().replace(/^export\s+/, ''))
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^['"]|['"]$/g, '')]; }));
}
const env = parseEnv(PROD ? '.env.prod' : '.env.local');
const url = PROD ? env.PROD_SUPABASE_URL : env.SUPABASE_URL;
const key = PROD ? env.PROD_SUPABASE_SERVICE_ROLE_KEY : env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) notRun('Supabase URL / service-role key missing for this target');
const REF = new URL(url).hostname.split('.')[0];
const sb = createReadOnlyClient(createClient, url, key, { auth: { persistSession: false } }, { label: 'verify-plausibility' });

async function all(table, cols, order) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select(cols).order(order).range(from, from + 999);
    if (error) notRun(`${table}: ${error.message}`);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

const [markets, latest, history, cronRuns, ow, pw] = await Promise.all([
  all('markets', 'id,kind,resolution_status,backfill_status,config', 'id'),
  all('market_latest', 'market_id,fetched_at,lifecycle_state,methodology_version,record', 'market_id'),
  all('market_history', 'id,market_id,snapshot_date,snapshot_hour,source,probability,dominant_prob,dominant_outcome,implied_median', 'id'),
  all('cron_runs', 'id,started_at,completed_at,run_date,snapshot_hour,status,failed,failures,backfill_retried', 'id'),
  all('org_watchlist', 'market_id,created_at', 'market_id'),
  all('personal_watchlist', 'market_id,created_at', 'market_id'),
]);
// R16 input (prod only): one row each, newest first
let calibration;
if (PROD) {
  const one = async (table, col) => {
    const { data, error } = await sb.from(table).select(col).order(col, { ascending: false }).limit(1);
    if (error) notRun(`${table}: ${error.message}`);
    return data?.[0]?.[col] ?? null;
  };
  const [binsBuiltAt, newestProcessedAt] = await Promise.all([one('calibration_bins', 'built_at'), one('calibration_markets', 'processed_at')]);
  calibration = binsBuiltAt === null ? null : { binsBuiltAt, newestProcessedAt };
}
const watchedSince = {};
for (const w of [...ow, ...pw]) {
  const t = Date.parse(w.created_at);
  if (!(w.market_id in watchedSince) || t < watchedSince[w.market_id]) watchedSince[w.market_id] = t;
}

const now = Date.now();
const findings = evaluatePlausibility({ env: PROD ? 'prod' : 'dev', now, markets, latest, history, cronRuns, watchedSince, ...(PROD ? { calibration } : {}) });
const red = findings.filter((f) => f.severity === 'RED');

if (JSON_OUT) {
  console.log(JSON.stringify({ target: `${PROD ? 'PROD' : 'DEV'} ${REF}`, at: new Date(now).toISOString(), thresholds: T, findings }, null, 2));
} else {
  console.log(`Plausibility gate · Target: ${PROD ? 'PROD' : 'DEV'} ${REF} · ${new Date(now).toISOString()}`);
  console.log(`population: ${markets.length} markets · ${Object.keys(watchedSince).length} watched · ${history.length} history rows · ${cronRuns.length} ledger rows`);
  if (!PROD) console.log('note: R1–R6 (pipeline + cron-clock) and R16 (calibration refresh) not evaluated on dev — dev has no cron.');
  for (const sev of ['RED', 'AMBER', 'INFO']) {
    const fs = findings.filter((f) => f.severity === sev);
    console.log(`\n${sev} (${fs.length})`);
    for (const f of fs) console.log(`  [${f.rule}] ${f.detail}`);
  }
  console.log(`\n${red.length ? `FAIL: ${red.length} RED finding(s)` : 'PASS: no RED findings'}`);
}
process.exit(red.length ? 1 : 0);
