// scripts/gates/verify-edges.mjs — READ-ONLY gate for the edge screener (phase 1).
//
//   node scripts/gates/verify-edges.mjs           # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
//   node scripts/gates/verify-edges.mjs --prod    # prod (.env.prod)
//
// Checks: stored universe fresh (<=45 min, not future), chunk count matches pointer, decodes with sha verified;
// edges_current updated <=5 min ago (empty is a pass with a note); every edge validates, re-hashes, replays;
// no tradable edge with net<=0 / unknown fee / daysToResolution<=0; every `opened` id has an earliest-seq anchor;
// logged_edge non-null; row.id === edge.id; tradable === (net>0 && fee known && !pastEnd && family!=='deadline'
// && !belowMin) and reason is the precedence-first one; replay matches shares/perShareCost/gross/net/fees;
// count:'exact' on edges_current equals the paged total; close grace (0028): absent_scans in 0..2, and rows missing at
// the last scan skip the universe-dependent replay (pre-0028: the column is absent, a note says so); no id has two
// `opened` events in one minute in the last 48 h (overlapping scans, PR 2.2). Fee rule (PR 4.2): a row carrying
// feeModel 'worst_of_two_topup' replays under that rule (top-up walk; net, netUsdcFee, netShareFee, legShares re-derived);
// a row without it replays under the pre-4.2 USDC-only rule it was computed under, and a note counts the tradable
// old rows the new rule would flip. No writes anywhere.
// Final line: "PASS (N edges, M anchors, universe vX)" or "FAIL (...)".
// Exit (D19): 0 all passed · 1 real failure · 2 not run by design (env / tables missing) + recipe.

import { operatorClients } from '../operator-env.mjs';
import { decodeUniverse, isSharded } from '../../lib/universe-codec.mjs';
import {
  checkUniverse,
  checkEdgesFresh,
  checkEdge,
  checkAnchors,
  buildTokenFeeFn,
  buildStructureIndex,
  classifyProbe,
  checkCount,
  summaryLine,
  isWorstOfTwo,
  isResolutionRule,
  checkAbsent,
  checkDuplicateOpened,
} from '../../lib/verify-edges-checks.mjs';

const TABLES = ['edges_current', 'edge_events', 'scan_universe', 'edge_anchors', 'scan_universe_chunks'];

const { url, banner, sr } = operatorClients(process.argv.slice(2), { label: 'verify-edges' }); // read-only clients
console.log(`[verify-edges] ${banner}`);

// exit 2 ONLY for a genuinely missing table (PGRST205 / 42P01 / "does not exist"); a bare 404 (wrong URL,
// project paused) is a real failure (exit 1) and prints the URL + error.
const absent = [],
  probeErrors = [];
for (const t of TABLES) {
  const { error, status } = await sr.from(t).select('*').limit(0);
  const kind = classifyProbe({ error, status });
  if (kind === 'missing') absent.push(t);
  else if (kind === 'error') probeErrors.push(`${t}: HTTP ${status ?? '?'} ${error.code ?? ''} ${error.message} (url ${url})`);
}
if (absent.length) {
  console.error(
    `[verify-edges] NOT RUN: missing table(s): ${absent.map((t) => `public.${t}`).join(', ')}\n  recipe: apply 0017 + 0018 + 0019 (supabase/migrations/0017_edges.sql, 0018_universe_chunks.sql, 0019_edges_append_only.sql), then \`notify pgrst, 'reload schema';\`, then re-run.`,
  );
  process.exit(2);
}
if (probeErrors.length) {
  console.error(`[verify-edges] FAIL: probe errors:\n  ${probeErrors.join('\n  ')}`);
  process.exit(1);
}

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
const absorb = (r) => {
  failures.push(...r.failures);
  notes.push(...(r.notes ?? []));
};
const nowMs = Date.now();
const totals = { edges: 0, anchors: 0, version: null };

try {
  // universe
  let { data: pointer, error: pe } = await sr.from('scan_universe').select('version,sha256,chunk_count,gz_bytes,events,refreshed_at').eq('id', 1).maybeSingle();
  if (pe) throw new Error(`scan_universe: ${pe.message}`);
  // sharded layout (0030): the manifest column; absent column (0030 not applied) -> combined layout
  const withManifest = await sr.from('scan_universe').select('version,sha256,chunk_count,gz_bytes,events,refreshed_at,manifest').eq('id', 1).maybeSingle();
  if (!withManifest.error && withManifest.data) pointer = withManifest.data;
  else if (withManifest.error) notes.push(`universe: no manifest column (${withManifest.error.code ?? ''} ${withManifest.error.message}) -> combined layout`);
  let chunkRows = [];
  if (isSharded(pointer)) {
    const versions = [...new Set([...pointer.manifest.shards, pointer.manifest.fee].map((e) => e.version))];
    for (let i = 0; i < versions.length; i += 20) {
      const part = versions.slice(i, i + 20);
      for (let from = 0; ; from += 20) {
        const { data, error } = await sr
          .from('scan_universe_chunks')
          .select('version,idx,data')
          .in('version', part)
          .order('version')
          .order('idx')
          .range(from, from + 19);
        if (error) throw new Error(`scan_universe_chunks: ${error.message}`);
        chunkRows.push(...data);
        if (data.length < 20) break;
      }
    }
  } else if (pointer?.version) {
    for (let from = 0; ; from += 5) {
      const { data, error } = await sr
        .from('scan_universe_chunks')
        .select('idx,data')
        .eq('version', pointer.version)
        .order('idx')
        .range(from, from + 4);
      if (error) throw new Error(`scan_universe_chunks: ${error.message}`);
      chunkRows.push(...data);
      if (data.length < 5) break;
    }
  }
  const u = checkUniverse({ pointer, chunkRows, nowMs, decode: decodeUniverse });
  absorb(u);
  totals.version = pointer?.version ?? null;

  // edges_current
  let rows;
  try {
    rows = await pageAll(() => sr.from('edges_current').select('id,edge,logged_edge,updated_at,absent_scans').order('id'));
  } catch (e) {
    if (!/absent_scans.*does not exist|column .*absent_scans/.test(e.message)) throw e;
    notes.push('edges_current.absent_scans missing: migration 0028 not applied (close grace off; every row checked in full)');
    rows = await pageAll(() => sr.from('edges_current').select('id,edge,logged_edge,updated_at').order('id'));
  }
  absorb(checkAbsent(rows));
  totals.edges = rows.length;
  const exact = await sr.from('edges_current').select('id', { count: 'exact', head: true });
  if (exact.error) failures.push(`edges_current exact count: ${exact.error.message}`);
  else absorb(checkCount('edges_current', exact.count, rows.length));
  absorb(checkEdgesFresh({ rows, nowMs }));

  const tokenFeeFn = u.decoded ? buildTokenFeeFn(u.decoded) : new Map();
  const structureOf = u.decoded ? buildStructureIndex(u.decoded) : null;
  if (!u.decoded && rows.length) notes.push('universe unreadable: fee replay skipped for all edges');
  let skipped = 0,
    newRuleRows = 0,
    oldRuleRows = 0,
    resRuleRows = 0;
  const resFlags = { proposed: 0, disputed: 0 };
  const flips = [];
  for (const r of rows) {
    const c = checkEdge(r.edge, { tokenFeeFn, logged: r.logged_edge, rowId: r.id, structureOf, absent: r.absent_scans > 0 });
    failures.push(...c.failures);
    if (c.replaySkipped) skipped++;
    if (isWorstOfTwo(r.edge)) newRuleRows++;
    else oldRuleRows++;
    if (isResolutionRule(r.edge)) resRuleRows++;
    if (r.edge?.resolution === 'proposed' || r.edge?.resolution === 'disputed') resFlags[r.edge.resolution]++;
    if (c.newRule?.flips) flips.push({ id: r.edge.id, ...c.newRule });
  }
  notes.push(`${rows.length} edges checked (schema, hash, replay, tradable invariants, logged_edge)`);
  if (skipped) notes.push(`replay skipped (fee unknown): ${skipped} edge(s)`);
  // PR 4.2: each row is replayed under the fee rule it was computed under (feeModel present = worst of two, top-up sizing)
  notes.push(`fee rule: ${newRuleRows} row(s) worst_of_two_topup, ${oldRuleRows} row(s) pre-4.2 USDC-only (replayed under their own rule)`);
  if (oldRuleRows) {
    notes.push(`pre-4.2 tradable rows that the 4.2 rule (top-up, worst of two) would make untradable, on their stored books: ${flips.length}`);
    for (const f of flips.slice(0, 10)) notes.push(`  would flip: edge ${f.id} net USDC ${f.netUsdcFee} / shares ${f.netShareFee} (${f.shares} sh)`);
  }

  // PR 6.4: each row is replayed under the reason order it was computed under (resolutionRule present = 6.4 order)
  notes.push(
    `reason order: ${resRuleRows} row(s) uma_status_v1, ${rows.length - resRuleRows} row(s) pre-6.4 (replayed under their own order); resolution flags: ${resFlags.proposed} proposed, ${resFlags.disputed} disputed`,
  );

  // anchors
  const events = await pageAll(() => sr.from('edge_events').select('edge_id,kind,seq,at').eq('kind', 'opened').order('seq'));
  const anchors = await pageAll(() => sr.from('edge_anchors').select('edge_id,opened_seq').order('edge_id'));
  totals.anchors = anchors.length;
  absorb(checkAnchors(events, anchors));
  absorb(checkDuplicateOpened(events, nowMs)); // PR 2.2: one log_scan transaction per scan + the 0026 lease
} catch (e) {
  failures.push(`read error: ${e.message}`);
}

for (const n of notes) console.log(`  ok   ${n}`);
for (const f of failures) console.log(`  FAIL ${f}`);
console.log(`\n${summaryLine({ failures, ...totals })}`);
process.exit(failures.length ? 1 : 0);
