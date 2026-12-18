// scripts/gates/verify-edges-schema.mjs — verifies migrations 0017 + 0018 + 0019 (edges tables, chunked universe,
// append-only enforcement) on a live project.
//
//   node scripts/gates/verify-edges-schema.mjs           # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//                                                  #   NEXT_PUBLIC_SUPABASE_ANON_KEY)
//   node scripts/gates/verify-edges-schema.mjs --prod    # prod (.env.prod: PROD_SUPABASE_URL, PROD_SUPABASE_SERVICE_ROLE_KEY,
//                                                  #   PROD_PUBLIC_APP_URL + PROD_SUPABASE_ANON_KEY)
//
// service role: insert + read back a row in each table. edge_events and edge_anchors are append-only /
// insert-once, so ONE fixed marked row each ('verify-edges-schema-LEAVE-ME') is inserted once and re-used
// on later runs (no new rows per run). edges_current gets a `verify-` row that is deleted; scan_universe is
// only probed if empty (own marked row, deleted after); scan_universe_chunks gets a marked row, deleted after — a real id=1 row is never touched. Every cleanup
// error is a FAIL.
// Read-only mode is ON when --prod is passed OR the resolved URL targets the prod project (host starts with
// the prod ref, or equals PROD_SUPABASE_URL in .env.prod) — see isProdTarget(); the reason is printed.
// Read-only mode is STRICTLY READ-ONLY (owner instruction): no insert/update/upsert/delete/rpc on any table. Every
// write probe and cleanup prints "skipped on prod (read-only)". Only the limit-0 existence probes, the anon
// select checks and read-backs run. STRUCTURAL guard: in read-only mode both clients come from operatorClients()
// read-only (lib/read-only-client.mjs), which throws on any mutating call, so a future edit cannot add a prod write.
// 0019 (dev only): a service-role DELETE on edge_events and edge_anchors must be DENIED (42501). The probe
// filters on an id no real edge can have, so it deletes nothing even where it is allowed. If it is allowed,
// 0019 is not applied: "0019 not applied", exit 2 (unless a real failure makes it exit 1). It cannot be proved
// without attempting a delete, so in read-only mode it is skipped and must be verified on dev.
// anon key: select on each table passes only on empty data with no error, or Postgres 42501.
// Exit (D19): 0 pass · 1 fail · 2 not run (env missing / migration not applied) + recipe.

import { pathToFileURL } from 'node:url';
import { operatorClients } from '../operator-env.mjs';
import { classifyProbe, classifyDeleteProbe } from '../../lib/verify-edges-checks.mjs';
import { SCHEMA_PROBE_EDGE_ID } from '../../lib/probe-fixtures.mjs';


// PROD_REF / isProdTarget live in scripts/operator-env.mjs and the guard in lib/read-only-client.mjs (one helper
// for every gate); re-exported here for older callers.
export { PROD_REF, isProdTarget } from '../operator-env.mjs';

async function main() {
  const RECIPE = 'recipe: apply supabase/migrations/0017_edges.sql, 0018_universe_chunks.sql, then 0019_edges_append_only.sql in the Supabase SQL editor for this project, then re-run.';
  const notRun = (m) => { console.error(`[edges-schema] NOT RUN: ${m}\n  ${RECIPE}`); process.exit(2); };

  // dev-write mode: raw clients on dev (write probes); a prod target (--prod, or a URL that IS the prod project —
  // see isProdTarget) gets read-only clients by construction (lib/read-only-client.mjs: no insert/update/upsert/
  // delete/rpc, client and transport layer), so a future edit cannot add a prod write by accident.
  const { url, banner, sr, anon, readOnly: READ_ONLY, reason } = operatorClients(process.argv.slice(2),
    { mode: 'dev-write', prodReadOnly: true, anon: true, label: 'edges-schema', options: { auth: { persistSession: false } } });
  console.log(`[edges-schema] ${banner}`);
  console.log(READ_ONLY ? `[edges-schema] read-only mode: ${reason}` : '[edges-schema] dev target: write probes enabled');
  if (!anon) notRun('anon key missing (NEXT_PUBLIC_SUPABASE_ANON_KEY for dev, PROD_SUPABASE_ANON_KEY in .env.prod for --prod)');
  const skipProd = (what) => console.log(`  skip ${what}: skipped on prod (read-only)`);
  const TABLES = ['edges_current', 'edge_events', 'scan_universe', 'edge_anchors', 'scan_universe_chunks'];
  const failures = [];
  const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures.push(msg); };

  const MARK = SCHEMA_PROBE_EDGE_ID; // shared: the scorer and verify-scores skip exactly this id (R14)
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

  if (READ_ONLY) {
    // read-only: no write probe, no cleanup on any table
    for (const what of ['edges_current insert/read-back/delete', 'edge_events LEAVE-ME insert + bad-kind insert probe',
      'edge_anchors LEAVE-ME insert', 'scan_universe insert/delete', 'scan_universe_chunks upsert/delete']) skipProd(what);
  } else {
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
  }

  // anon: PASS only on empty data with no error, or Postgres 42501 (permission denied)
  for (const t of TABLES) {
    const { data, error } = await anon.from(t).select('*').limit(1);
    const ok = error ? error.code === '42501' : (data ?? []).length === 0;
    check(ok, `anon select on ${t}: ${error ? `error ${error.code ?? '?'} ${error.message}` : `${(data ?? []).length} rows`}`);
  }

  // 0019: service-role DELETE must be denied on the append-only tables. The filter matches no real row.
  // Unprovable without attempting a delete, so DEV ONLY; prod must be verified on dev.
  let notApplied = false;
  if (READ_ONLY) console.log('  skip 0019 delete-denied check: skipped on prod (read-only) — verify 0019 on dev (run without --prod)');
  for (const t of READ_ONLY ? [] : ['edge_events', 'edge_anchors']) {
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
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();
