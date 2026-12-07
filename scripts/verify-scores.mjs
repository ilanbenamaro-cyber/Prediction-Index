// scripts/verify-scores.mjs — READ-ONLY gate for the signal record (phase 3, spec §10).
//
//   node scripts/verify-scores.mjs           # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
//   node scripts/verify-scores.mjs --prod    # prod (.env.prod)
//
// Checks: every live signal_scores row re-fetched from gamma, re-hashed and replayed with scoreSignal (mismatch =
// fail; gamma changed since scoring = "resolution changed — correction needed"); every row's stored hash is the hash
// of its stored legs; excluded rows are not replayed for status but any numbers must equal the fresh score, and a
// pre-resolution exclusion carries the empty-legs hash; the scored event really is the earliest qualifying one (anchor
// seq for basis anchor); no duplicate live rows; no candidate with all legs settled left unscored > 24 h after its
// newest leg closed (ruling R7); awaiting (closed > 7 days, not settled) listed AMBER, never a failure; count:'exact' on
// signal_scores, the opened/resized events and the anchors (edge + calibration) equals the paged totals. No writes anywhere: the client is wrapped by readOnlyGuard (always on), and
// gamma is only read (public GET).
// Final line: "PASS (N scored, V void, X excluded, O open, A awaiting)" or "FAIL (...)".
// Exit (D19): 0 all passed · 1 real failure · 2 not run by design (env / tables missing) + recipe.

import { createClient } from '@supabase/supabase-js';
import { resolveTarget } from './operator-env.mjs';
import { readOnlyGuard } from './verify-edges-schema.mjs';
import { classifyProbe, checkCount } from '../lib/verify-edges-checks.mjs';
import { readAllPages } from '../lib/screener-format.mjs';
import { readSignalLogs, chainTails, liveSummary, scoreKey } from '../lib/record-store.mjs';
import { createPoller } from '../lib/ingest/poller.mjs';
import {
  checkScoreRow, checkQualifying, checkUnscored, awaitingList, checkDuplicates, liveCounts, legMarketIds, summaryLine,
  evaluateCandidates, checkLogCounts,
} from '../lib/verify-scores-checks.mjs';

const TABLES = ['signal_scores', 'edge_events', 'edge_anchors'];
const COLS = 'id, kind, signal_id, basis, event_seq, status, reason, legs, resolution_sha256, shares, cost, fees, paid, pnl, ret, promised_met, won, scored_at, supersedes';

const { url, serviceKey, banner } = resolveTarget(process.argv.slice(2));
console.log(`[verify-scores] ${banner}`);
console.log('[verify-scores] read-only: selects only (readOnlyGuard on), gamma GET only');
const sr = readOnlyGuard(createClient(url, serviceKey, { auth: { persistSession: false } }), true);

// exit 2 ONLY for a genuinely missing table; any other probe error is a real failure (exit 1) with the URL.
const absent = [], probeErrors = [];
for (const t of TABLES) {
  const { error, status } = await sr.from(t).select('*').limit(0);
  const kind = classifyProbe({ error, status });
  if (kind === 'missing') absent.push(t);
  else if (kind === 'error') probeErrors.push(`${t}: HTTP ${status ?? '?'} ${error.code ?? ''} ${error.message} (url ${url})`);
}
if (absent.length) {
  const edgeTables = absent.some((t) => t !== 'signal_scores');
  console.error(`[verify-scores] NOT RUN: missing table(s): ${absent.map((t) => `public.${t}`).join(', ')}\n  recipe: apply `
    + `${edgeTables ? 'supabase/migrations/0017_edges.sql (edge log) and ' : ''}supabase/migrations/0021_signal_scores.sql in the `
    + "Supabase SQL editor for this project, then `notify pgrst, 'reload schema';`, then re-run.");
  process.exit(2);
}
if (probeErrors.length) { console.error(`[verify-scores] FAIL: probe errors:\n  ${probeErrors.join('\n  ')}`); process.exit(1); }

const failures = [];
const notes = [];
const amber = [];
const absorb = (r) => { failures.push(...r.failures); notes.push(...(r.notes ?? [])); };
const nowMs = Date.now();
const totals = { scored: 0, void: 0, excluded: 0, open: 0, awaiting: 0 };

try {
  const rows = await readAllPages((from, to) => sr.from('signal_scores').select(COLS).order('id', { ascending: true }).range(from, to));
  const exact = await sr.from('signal_scores').select('id', { count: 'exact', head: true });
  if (exact.error) failures.push(`signal_scores exact count: ${exact.error.message}`);
  else absorb(checkCount('signal_scores', exact.count, rows.length));

  const { tails, duplicates } = chainTails(rows);
  absorb(checkDuplicates(duplicates));
  Object.assign(totals, liveCounts(tails));
  const live = new Map([...tails].map(([k, r]) => [k, liveSummary(r)]));
  const liveIds = new Set([...tails.values()].map((r) => Number(r.id)));

  const logs = await readSignalLogs(sr);
  const logOf = new Map(logs.map((lg) => [`${lg.kind}|${lg.signalId}`, lg]));

  // count:'exact' cross-check of the log reads (a truncated page read must not drop signals and PASS).
  // Events: compare to the events readSignalLogs returned. Anchors: readSignalLogs keeps only anchors of signals
  // with events, so they get their own paged read here (same readAllPages, so a truncation shows as a mismatch).
  const LOGS = [
    { kind: 'edge', events: 'edge_events', anchors: 'edge_anchors', idCol: 'edge_id', optional: false },
    { kind: 'calibration', events: 'calibration_events', anchors: 'calibration_anchors', idCol: 'signal_id', optional: true },
  ];
  const countRows = [];
  for (const L of LOGS) {
    const ev = await sr.from(L.events).select('seq', { count: 'exact', head: true }).in('kind', ['opened', 'resized']);
    const evMissing = L.optional && !!ev.error && classifyProbe({ error: ev.error }) === 'missing';
    if (ev.error && !evMissing) failures.push(`${L.events} exact count: ${ev.error.message}`);
    else countRows.push({ table: `${L.events} (opened/resized)`, exact: ev.count, missing: evMissing,
      paged: logs.filter((lg) => lg.kind === L.kind).reduce((n, lg) => n + lg.events.length, 0) });

    const an = await sr.from(L.anchors).select(L.idCol, { count: 'exact', head: true });
    const anMissing = L.optional && !!an.error && classifyProbe({ error: an.error }) === 'missing';
    if (an.error && !anMissing) { failures.push(`${L.anchors} exact count: ${an.error.message}`); continue; }
    const anRows = anMissing ? [] : await readAllPages((from, to) => sr.from(L.anchors).select(L.idCol).order(L.idCol, { ascending: true }).range(from, to));
    countRows.push({ table: L.anchors, exact: an.count, missing: anMissing, paged: anRows.length });
  }
  absorb(checkLogCounts(countRows));
  const payloadOf = (row) => logOf.get(`${row.kind}|${row.signal_id}`)?.events.find((e) => e.seq === Number(row.event_seq))?.payload ?? null;

  // gamma: every leg of every live row's scored event + every candidate's legs (one batched read)
  const ids = new Set();
  for (const r of tails.values()) for (const id of legMarketIds(r.kind, payloadOf(r))) ids.add(id);
  for (const lg of logs) for (const e of lg.events) for (const id of legMarketIds(lg.kind, e.payload)) ids.add(id);
  const markets = ids.size ? await createPoller({ userAgent: 'prediction-index/1.0 (verify-scores)' }).getClosedMarkets([...ids]) : new Map();
  notes.push(`gamma: ${markets.size} of ${ids.size} leg market(s) closed`);

  let scoredAtMax = null;
  for (const r of rows) {
    if (r.scored_at && (!scoredAtMax || Date.parse(r.scored_at) > Date.parse(scoredAtMax))) scoredAtMax = r.scored_at;
    const lg = logOf.get(`${r.kind}|${r.signal_id}`);
    if (!lg) { failures.push(`${scoreKey(r.kind, r.signal_id, r.basis)} #${r.id}: no event log for this signal`); continue; }
    absorb(checkQualifying(r, lg.events, lg.anchorSeq));
    absorb(checkScoreRow(r, payloadOf(r), markets, { superseded: !liveIds.has(Number(r.id)) }));
  }
  notes.push(`${rows.length} score row(s) checked (${tails.size} live, ${rows.length - tails.size} superseded): hash, qualifying event, replay`);

  const evaluated = evaluateCandidates(logs, live, markets, nowMs);
  const u = checkUnscored(evaluated, markets, nowMs, scoredAtMax);
  absorb(u);
  totals.open = u.open;
  totals.awaiting = u.awaiting;
  amber.push(...awaitingList(evaluated, markets));
} catch (e) {
  failures.push(`read error: ${e?.message ?? e}`);
}

for (const n of notes) console.log(`  ok   ${n}`);
for (const a of amber) console.log(`  INFO ${a}`);
for (const f of failures) console.log(`  FAIL ${f}`);
console.log(`\n${summaryLine({ failures, ...totals })}`);
process.exit(failures.length ? 1 : 0);
