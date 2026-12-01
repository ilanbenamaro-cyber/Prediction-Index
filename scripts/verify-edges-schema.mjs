// scripts/verify-edges-schema.mjs — verifies migration 0017 (edges tables) on a live project.
//
//   node scripts/verify-edges-schema.mjs           # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//                                                  #   NEXT_PUBLIC_SUPABASE_ANON_KEY)
//   node scripts/verify-edges-schema.mjs --prod    # prod (.env.prod: PROD_SUPABASE_URL, PROD_SUPABASE_SERVICE_ROLE_KEY,
//                                                  #   PROD_PUBLIC_APP_URL + PROD_SUPABASE_ANON_KEY)
//
// service role: insert + read back one row per table (ids prefixed `verify-`), delete own rows —
// except edge_events (append-only): leaves ONE row, edge_id 'verify-edges-schema-LEAVE-ME'.
// anon key: a select on each table must return no rows or be denied.
// Exit (D19): 0 pass · 1 fail · 2 not run (env missing / migration not applied) + recipe.

import { createClient } from '@supabase/supabase-js';
import { readFileSync, existsSync } from 'node:fs';
import { resolveTarget } from './operator-env.mjs';

const RECIPE = 'recipe: apply supabase/migrations/0017_edges.sql in the Supabase SQL editor for this project, then re-run.';
const notRun = (m) => { console.error(`[edges-schema] NOT RUN: ${m}\n  ${RECIPE}`); process.exit(2); };

const { url, serviceKey, banner } = resolveTarget(process.argv.slice(2));
console.log(`[edges-schema] ${banner}`);

let anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
if (process.argv.includes('--prod') && existsSync('.env.prod')) {
  const m = readFileSync('.env.prod', 'utf8').match(/^\s*(?:export\s+)?PROD_SUPABASE_ANON_KEY=(.*)$/m);
  anonKey = m ? m[1].trim().replace(/^['"]|['"]$/g, '') : undefined;
}
if (!anonKey) notRun('anon key missing (NEXT_PUBLIC_SUPABASE_ANON_KEY for dev, PROD_SUPABASE_ANON_KEY in .env.prod for --prod)');

const sr = createClient(url, serviceKey, { auth: { persistSession: false } });
const anon = createClient(url, anonKey, { auth: { persistSession: false } });
const TABLES = ['edges_current', 'edge_events', 'scan_universe', 'edge_anchors'];
const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures.push(msg); };
const missing = (e) => e && (e.code === 'PGRST205' || e.code === '42P01' || /could not find the table|does not exist/i.test(e.message));

// existence probe first -> exit 2 if migration not applied
for (const t of TABLES) {
  const { error } = await sr.from(t).select('*', { head: true, count: 'exact' });
  if (missing(error)) notRun(`table public.${t} not found (migration 0017 not applied)`);
  if (error) notRun(`${t}: ${error.message}`);
}

const now = new Date().toISOString();
const ID = `verify-${Date.now()}`;
const edge = { id: ID, shares: 1, netPerShare: 0.01 };
try {
  // edges_current
  let r = await sr.from('edges_current').insert({ id: ID, edge, first_seen_at: now, updated_at: now });
  check(!r.error, `edges_current insert ${r.error?.message ?? ''}`);
  r = await sr.from('edges_current').select('id,edge').eq('id', ID).maybeSingle();
  check(r.data?.edge?.id === ID, 'edges_current read-back');

  // edge_events (append-only: leave the marked row)
  r = await sr.from('edge_events').insert({ edge_id: 'verify-edges-schema-LEAVE-ME', kind: 'opened', edge, books: [], books_sha256: 'verify' }).select('seq').single();
  check(!r.error && r.data?.seq != null, `edge_events insert ${r.error?.message ?? ''}`);
  const seq = r.data?.seq;
  r = await sr.from('edge_events').select('seq,kind').eq('seq', seq).maybeSingle();
  check(r.data?.kind === 'opened', 'edge_events read-back');
  r = await sr.from('edge_events').insert({ edge_id: ID, kind: 'bogus', edge });
  check(!!r.error, 'edge_events rejects kind outside opened/resized/closed');

  // edge_anchors (FK to the event just inserted)
  if (seq != null) {
    r = await sr.from('edge_anchors').insert({ edge_id: ID, opened_seq: seq, per_share_cost: 0.9, shares: 1 });
    check(!r.error, `edge_anchors insert ${r.error?.message ?? ''}`);
    r = await sr.from('edge_anchors').select('edge_id,opened_seq').eq('edge_id', ID).maybeSingle();
    check(r.data?.edge_id === ID, 'edge_anchors read-back');
  }

  // scan_universe (single row id=1: only touch it if empty, so we never clobber a real refresh)
  const cur = await sr.from('scan_universe').select('id').eq('id', 1).maybeSingle();
  if (cur.data) console.log('  skip scan_universe write (row exists; not clobbering a real refresh)');
  else {
    r = await sr.from('scan_universe').insert({ id: 1, structures: [], fees: {}, events: 0, refreshed_at: now });
    check(!r.error, `scan_universe insert ${r.error?.message ?? ''}`);
    r = await sr.from('scan_universe').select('id,events').eq('id', 1).maybeSingle();
    check(r.data?.id === 1, 'scan_universe read-back');
    await sr.from('scan_universe').delete().eq('id', 1);
  }
} finally {
  await sr.from('edge_anchors').delete().eq('edge_id', ID);
  await sr.from('edges_current').delete().eq('id', ID);
}

// anon: no rows / denied
for (const t of TABLES) {
  const { data, error } = await anon.from(t).select('*').limit(1);
  check(!!error || (data ?? []).length === 0, `anon select on ${t} returns nothing (${error ? 'denied' : 'empty'})`);
}

console.log(failures.length ? `\nFAIL: ${failures.length} check(s) failed` : '\nPASS');
process.exit(failures.length ? 1 : 0);
