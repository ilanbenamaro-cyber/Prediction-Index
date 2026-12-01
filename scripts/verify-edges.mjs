// scripts/verify-edges.mjs — READ-ONLY gate for the edge screener (phase 1).
//
//   node scripts/verify-edges.mjs           # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
//   node scripts/verify-edges.mjs --prod    # prod (.env.prod)
//
// Checks: stored universe fresh (<=45 min, not future), chunk count matches pointer, decodes with sha verified;
// edges_current updated <=5 min ago (empty is a pass with a note); every edge validates, re-hashes, replays;
// no tradable edge with net<=0 / unknown fee / daysToResolution<=0; every `opened` id has an earliest-seq anchor;
// logged_edge non-null. No writes anywhere.
// Exit (D19): 0 all passed · 1 real failure · 2 not run by design (env / tables missing) + recipe.

import { createClient } from '@supabase/supabase-js';
import { resolveTarget } from './operator-env.mjs';
import { decodeUniverse } from '../lib/universe-codec.mjs';
import {
  checkUniverse, checkEdgesFresh, checkEdge, checkAnchors, buildTokenFeeFn,
} from '../lib/verify-edges-checks.mjs';

const TABLES = ['edges_current', 'edge_events', 'scan_universe', 'edge_anchors', 'scan_universe_chunks'];
const missing = (e) => e && (e.code === 'PGRST205' || e.code === '42P01' || /could not find the table|does not exist/i.test(e.message));

const { url, serviceKey, banner } = resolveTarget(process.argv.slice(2));
console.log(`[verify-edges] ${banner}`);
const sr = createClient(url, serviceKey, { auth: { persistSession: false } });

const absent = [], probeErrors = [];
for (const t of TABLES) {
  const { error, status } = await sr.from(t).select('*').limit(0);
  if (missing(error) || (error && status === 404)) absent.push(t);
  else if (error) probeErrors.push(`${t}: ${error.code ?? ''} ${error.message}`);
}
if (absent.length) {
  console.error(`[verify-edges] NOT RUN: missing table(s): ${absent.map((t) => `public.${t}`).join(', ')}\n  recipe: apply 0017 + 0018 (supabase/migrations/0017_edges.sql then 0018_universe_chunks.sql), then \`notify pgrst, 'reload schema';\`, then re-run.`);
  process.exit(2);
}
if (probeErrors.length) { console.error(`[verify-edges] FAIL: probe errors:\n  ${probeErrors.join('\n  ')}`); process.exit(1); }

async function pageAll(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

const failures = [];
const notes = [];
const absorb = (r) => { failures.push(...r.failures); notes.push(...(r.notes ?? [])); };
const nowMs = Date.now();

try {
  // universe
  const { data: pointer, error: pe } = await sr.from('scan_universe').select('version,sha256,chunk_count,gz_bytes,events,refreshed_at').eq('id', 1).maybeSingle();
  if (pe) throw new Error(`scan_universe: ${pe.message}`);
  let chunkRows = [];
  if (pointer?.version) {
    for (let from = 0; ; from += 5) {
      const { data, error } = await sr.from('scan_universe_chunks').select('idx,data').eq('version', pointer.version).order('idx').range(from, from + 4);
      if (error) throw new Error(`scan_universe_chunks: ${error.message}`);
      chunkRows.push(...data);
      if (data.length < 5) break;
    }
  }
  const u = checkUniverse({ pointer, chunkRows, nowMs, decode: decodeUniverse });
  absorb(u);

  // edges_current
  const rows = await pageAll(() => sr.from('edges_current').select('id,edge,logged_edge,updated_at').order('id'));
  absorb(checkEdgesFresh({ rows, nowMs }));

  const tokenFeeFn = u.decoded ? buildTokenFeeFn(u.decoded) : new Map();
  if (!u.decoded && rows.length) notes.push('universe unreadable: fee replay skipped for all edges');
  let skipped = 0;
  for (const r of rows) {
    const c = checkEdge(r.edge, { tokenFeeFn, logged: r.logged_edge });
    failures.push(...c.failures);
    if (c.replaySkipped) skipped++;
  }
  notes.push(`${rows.length} edges checked (schema, hash, replay, tradable invariants, logged_edge)`);
  if (skipped) notes.push(`replay skipped (fee unknown): ${skipped} edge(s)`);

  // anchors
  const events = await pageAll(() => sr.from('edge_events').select('edge_id,kind,seq').eq('kind', 'opened').order('seq'));
  const anchors = await pageAll(() => sr.from('edge_anchors').select('edge_id,opened_seq').order('edge_id'));
  absorb(checkAnchors(events, anchors));
} catch (e) {
  failures.push(`read error: ${e.message}`);
}

for (const n of notes) console.log(`  ok   ${n}`);
for (const f of failures) console.log(`  FAIL ${f}`);
console.log(failures.length ? `\nFAIL: ${failures.length} check(s) failed` : '\nPASS');
process.exit(failures.length ? 1 : 0);
