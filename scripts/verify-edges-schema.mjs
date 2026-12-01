// scripts/verify-edges-schema.mjs — verifies migrations 0017 + 0018 + 0019 (edges tables, chunked universe,
// append-only enforcement) on a live project.
//
//   node scripts/verify-edges-schema.mjs           # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//                                                  #   NEXT_PUBLIC_SUPABASE_ANON_KEY)
//   node scripts/verify-edges-schema.mjs --prod    # prod (.env.prod: PROD_SUPABASE_URL, PROD_SUPABASE_SERVICE_ROLE_KEY,
//                                                  #   PROD_PUBLIC_APP_URL + PROD_SUPABASE_ANON_KEY)
//
// service role: insert + read back a row in each table. edge_events and edge_anchors are append-only /
// insert-once, so ONE fixed marked row each ('verify-edges-schema-LEAVE-ME') is inserted once and re-used
// on later runs (no new rows per run). edges_current gets a `verify-` row that is deleted; scan_universe is
// only probed if empty (own marked row, deleted after); scan_universe_chunks gets a marked row, deleted after — a real id=1 row is never touched. Every cleanup
// error is a FAIL.
// --prod: the marked LEAVE-ME edge_events / edge_anchors inserts (and the bad-kind insert probe) are SKIPPED
// entirely — those tables are append-only, so on prod only read-only checks touch them.
// 0019: a service-role DELETE on edge_events and edge_anchors must be DENIED (42501). The probe filters on an
// id no real edge can have (real ids are 16-hex), so it deletes nothing even where it is allowed. If it is
// allowed, 0019 is not applied: that check prints "0019 not applied" and the run exits 2 (unless a real
// failure already makes it exit 1).
// anon key: select on each table passes only on empty data with no error, or Postgres 42501.
// Exit (D19): 0 pass · 1 fail · 2 not run (env missing / migration not applied) + recipe.

import { createClient } from '@supabase/supabase-js';
import { readFileSync, existsSync } from 'node:fs';
import { resolveTarget } from './operator-env.mjs';
import { classifyProbe, classifyDeleteProbe } from '../lib/verify-edges-checks.mjs';

const RECIPE = 'recipe: apply supabase/migrations/0017_edges.sql, 0018_universe_chunks.sql, then 0019_edges_append_only.sql in the Supabase SQL editor for this project, then re-run.';
const PROD = process.argv.includes('--prod');
const notRun = (m) => { console.error(`[edges-schema] NOT RUN: ${m}\n  ${RECIPE}`); process.exit(2); };

const { url, serviceKey, banner } = resolveTarget(process.argv.slice(2));
console.log(`[edges-schema] ${banner}`);

let anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
if (PROD && existsSync('.env.prod')) {
  const m = readFileSync('.env.prod', 'utf8').match(/^\s*(?:export\s+)?PROD_SUPABASE_ANON_KEY=(.*)$/m);
  anonKey = m ? m[1].trim().replace(/^['"]|['"]$/g, '') : undefined;
}
if (!anonKey) notRun('anon key missing (NEXT_PUBLIC_SUPABASE_ANON_KEY for dev, PROD_SUPABASE_ANON_KEY in .env.prod for --prod)');

const sr = createClient(url, serviceKey, { auth: { persistSession: false } });
const anon = createClient(url, anonKey, { auth: { persistSession: false } });
const TABLES = ['edges_current', 'edge_events', 'scan_universe', 'edge_anchors', 'scan_universe_chunks'];
const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures.push(msg); };

const MARK = 'verify-edges-schema-LEAVE-ME';
// existence probe FIRST, over all five tables (non-head select: a HEAD 404 carries no error body/code).
// Any missing table (PGRST205 / 42P01 / "does not exist" ONLY) -> exit 2 with the list + recipe, before any
// other check. Other probe errors, including a bare 404 (wrong URL / paused project) -> exit 1 with URL + error.
const absent = [], probeErrors = [];
for (const t of TABLES) {
  const { error, status } = await sr.from(t).select('*').limit(0);
  const kind = classifyProbe({ error, status });
  if (kind === 'missing') absent.push(t);
  else if (kind === 'error') probeErrors.push(`${t}: HTTP ${status ?? '?'} ${error.code ?? ''} ${error.message} (url ${url})`);
}
if (absent.length) {
  console.error(`[edges-schema] NOT RUN: missing table(s): ${absent.map((t) => `public.${t}`).join(', ')}\n`
    + "  recipe: apply supabase/migrations/0017_edges.sql, 0018_universe_chunks.sql, then 0019_edges_append_only.sql in the Supabase SQL editor for this project, then `notify pgrst, 'reload schema';`");
  process.exit(2);
}
if (probeErrors.length) { console.error(`[edges-schema] FAIL: probe errors:\n  ${probeErrors.join('\n  ')}`); process.exit(1); }

const now = new Date().toISOString();
const ID = `verify-${Date.now()}`;
const edge = { id: ID, shares: 1, netPerShare: 0.01 };
const cleanup = async (label, p) => { const r = await p; check(!r.error, `cleanup ${label}${r.error ? ': ' + r.error.message : ''}`); };
try {
  // edges_current
  let r = await sr.from('edges_current').insert({ id: ID, edge, logged_edge: edge, first_seen_at: now, updated_at: now });
  check(!r.error, `edges_current insert ${r.error?.message ?? ''}`);
  r = await sr.from('edges_current').select('id,edge,logged_edge').eq('id', ID).maybeSingle();
  check(r.data?.edge?.id === ID && r.data?.logged_edge?.id === ID, 'edges_current read-back');

  if (PROD) {
    // append-only tables on prod: read-only. Never insert the LEAVE-ME rows (or the bad-kind probe) there.
    console.log('  skip edge_events / edge_anchors LEAVE-ME inserts and the bad-kind insert probe (--prod: read-only checks only)');
    const ev = await sr.from('edge_events').select('seq,kind').order('seq').limit(1);
    check(!ev.error, `edge_events read ${ev.error?.message ?? `(${(ev.data ?? []).length} row sampled)`}`);
    const an = await sr.from('edge_anchors').select('edge_id,opened_seq').limit(1);
    check(!an.error, `edge_anchors read ${an.error?.message ?? `(${(an.data ?? []).length} row sampled)`}`);
  } else {
    // edge_events: the single marked row, insert-once
    let ev = await sr.from('edge_events').select('seq,kind').eq('edge_id', MARK).order('seq').limit(1).maybeSingle();
    if (ev.error) check(false, `edge_events read marked row: ${ev.error.message}`);
    if (!ev.data) {
      const ins = await sr.from('edge_events').insert({ edge_id: MARK, kind: 'opened', edge, books: [], books_sha256: 'verify' });
      check(!ins.error, `edge_events insert ${ins.error?.message ?? ''}`);
      ev = await sr.from('edge_events').select('seq,kind').eq('edge_id', MARK).order('seq').limit(1).maybeSingle();
    }
    check(ev.data?.kind === 'opened', 'edge_events read-back (marked row)');
    const seq = ev.data?.seq;
    r = await sr.from('edge_events').insert({ edge_id: MARK, kind: 'bogus', edge });
    check(r.error?.code === '23514', `edge_events rejects bad kind with check-violation 23514 (got ${r.error ? r.error.code ?? r.error.message : 'success'})`);

    // edge_anchors: the single marked row, insert-once
    if (seq != null) {
      let an = await sr.from('edge_anchors').select('edge_id,opened_seq').eq('edge_id', MARK).maybeSingle();
      if (an.error) check(false, `edge_anchors read marked row: ${an.error.message}`);
      if (!an.data) {
        const ins = await sr.from('edge_anchors').insert({ edge_id: MARK, opened_seq: seq, per_share_cost: 0.9, shares: 1 });
        check(!ins.error, `edge_anchors insert ${ins.error?.message ?? ''}`);
        an = await sr.from('edge_anchors').select('edge_id,opened_seq').eq('edge_id', MARK).maybeSingle();
      }
      check(an.data?.edge_id === MARK, 'edge_anchors read-back (marked row)');
    }
  }

  // scan_universe: only when empty
  const cur = await sr.from('scan_universe').select('id').eq('id', 1).maybeSingle();
  if (cur.error) check(false, `scan_universe probe: ${cur.error.message}`);
  else if (cur.data) console.log('  skip scan_universe write test: a real id=1 row exists (not touching it)');
  else {
    // pointer shape (0018): version/sha256/chunk_count/gz_bytes; structures/fees nullable
    const ins = await sr.from('scan_universe').insert({ id: 1, version: MARK, sha256: MARK, chunk_count: 0, gz_bytes: 0, events: 0, refreshed_at: now });
    check(!ins.error, `scan_universe insert (pointer columns, structures/fees null) ${ins.error?.message ?? ''}`);
    r = await sr.from('scan_universe').select('id,version').eq('id', 1).maybeSingle();
    check(r.data?.id === 1 && r.data?.version === MARK, 'scan_universe read-back');
    // delete only our own marked row
    if (r.data?.version === MARK) await cleanup('scan_universe', sr.from('scan_universe').delete().eq('id', 1));
  }

  // scan_universe_chunks: own marked row, written, read back, deleted (never touches real versions)
  const CK = { version: MARK, idx: 0, data: 'verify' };
  r = await sr.from('scan_universe_chunks').upsert(CK, { onConflict: 'version,idx' });
  check(!r.error, `scan_universe_chunks upsert ${r.error?.message ?? ''}`);
  r = await sr.from('scan_universe_chunks').select('version,idx,data').eq('version', MARK).eq('idx', 0).maybeSingle();
  check(r.data?.data === 'verify', 'scan_universe_chunks read-back');
  await cleanup('scan_universe_chunks', sr.from('scan_universe_chunks').delete().eq('version', MARK));
} finally {
  await cleanup('edges_current', sr.from('edges_current').delete().eq('id', ID));
}

// anon: PASS only on empty data with no error, or Postgres 42501 (permission denied)
for (const t of TABLES) {
  const { data, error } = await anon.from(t).select('*').limit(1);
  const ok = error ? error.code === '42501' : (data ?? []).length === 0;
  check(ok, `anon select on ${t}: ${error ? `error ${error.code ?? '?'} ${error.message}` : `${(data ?? []).length} rows`}`);
}

// 0019: service-role DELETE must be denied on the append-only tables. The filter matches no real row.
let notApplied = false;
for (const t of ['edge_events', 'edge_anchors']) {
  const r = await sr.from(t).delete().eq('edge_id', 'verify-edges-schema-delete-probe-no-such-row');
  const kind = classifyDeleteProbe(r);
  if (kind === 'denied') check(true, `service-role delete on ${t} denied (42501)`);
  else if (kind === 'allowed') { notApplied = true; console.log(`  NOT RUN service-role delete on ${t} was allowed: 0019 not applied`); }
  else check(false, `service-role delete probe on ${t}: ${r.error.code ?? '?'} ${r.error.message}`);
}

if (failures.length) { console.log(`\nFAIL: ${failures.length} check(s) failed`); process.exit(1); }
if (notApplied) {
  console.error(`\n[edges-schema] NOT RUN: 0019 not applied (append-only not enforced)\n  recipe: apply supabase/migrations/0019_edges_append_only.sql in the Supabase SQL editor for this project, then re-run.`);
  process.exit(2);
}
console.log('\nPASS');
process.exit(0);
