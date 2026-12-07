// scripts/verify-scores.mjs — READ-ONLY gate for the signal record (phase 3, spec §10).
//
//   node scripts/verify-scores.mjs           # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
//   node scripts/verify-scores.mjs --prod    # prod (.env.prod)
//
// Checks: every live signal_scores row re-fetched from gamma, re-hashed and replayed with scoreSignal (mismatch =
// fail; gamma changed since scoring = "resolution changed — correction needed"); every row's stored hash is the hash
// of its stored legs; excluded rows are not replayed for status but any numbers must equal the fresh score, and a
// pre-resolution exclusion carries the empty-legs hash; the scored event really is the earliest qualifying one (anchor
// seq for basis anchor; an anchor row of a signal that later qualified is history); an anchor-basis exclusion
// carried to the qualified live row (exclusion is per signal); gamma metadata changed with an identical outcome is
// AMBER; a signal with events but no anchor and no qualifying event fails (D20); no duplicate live rows; no candidate with all legs settled left unscored > 24 h after its
// newest leg closed (ruling R7); awaiting (closed > 7 days, not settled) listed AMBER, never a failure.
// Count cross-check: count:'exact' on signal_scores, the opened/resized events and the anchors (edge + calibration) is
// taken FIRST, before any paged read; each paged total must be >= its count. These tables only grow while the gate
// runs (the minute scan appends events and anchors, the hourly scorer inserts scores), so a strict compare would
// false-FAIL; a truncated read still fails (paged < exact). Insert-only tables never shift a page start past an
// unread row (an insert can only make a later page re-read a row), so >= is sound.
// No writes anywhere: the client is wrapped by readOnlyGuard (always on), and gamma is only read (public GET).
// Final line: "PASS (qualified: N scored, V void, X excluded, O open · anchor: N scored, V void, X excluded, O open,
// A awaiting)" or "FAIL (...)".
// Exit (D19): 0 all passed · 1 real failure · 2 not run by design (env / tables missing) + recipe.

import { createClient } from '@supabase/supabase-js';
import { resolveTarget } from './operator-env.mjs';
import { readOnlyGuard } from './verify-edges-schema.mjs';
import { classifyProbe } from '../lib/verify-edges-checks.mjs';
import { readAllPages } from '../lib/screener-format.mjs';
import { readSignalLogs, chainTails, liveSummary, scoreKey } from '../lib/record-store.mjs';
import { createPoller } from '../lib/ingest/poller.mjs';
import {
  checkScoreRow, checkQualifying, checkUnscored, awaitingList, checkDuplicates, liveCounts, legMarketIds, summaryLine,
  evaluateCandidates, checkLogCounts, checkExclusionCarried,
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
const absorb = (r) => { failures.push(...r.failures); notes.push(...(r.notes ?? [])); amber.push(...(r.amber ?? [])); };
const nowMs = Date.now();
const totals = {
  qualified: { scored: 0, void: 0, excluded: 0, open: 0 }, anchor: { scored: 0, void: 0, excluded: 0, open: 0 }, awaiting: 0,
};

try {
  // 1. every exact count first (tables only grow during the run; compare paged >= exact afterwards)
  const LOGS = [
    { kind: 'edge', events: 'edge_events', anchors: 'edge_anchors', idCol: 'edge_id', optional: false },
    { kind: 'calibration', events: 'calibration_events', anchors: 'calibration_anchors', idCol: 'signal_id', optional: true },
  ];
  const counted = (table, res, optional) => {
    const missing = optional && !!res.error && classifyProbe({ error: res.error }) === 'missing';
    if (res.error && !missing) { failures.push(`${table} exact count: ${res.error.message}`); return null; }
    return { exact: res.count, missing };
  };
  const scoresCount = counted('signal_scores', await sr.from('signal_scores').select('id', { count: 'exact', head: true }), false);
  const logCounts = [];
  for (const L of LOGS) {
    const ev = counted(L.events, await sr.from(L.events).select('seq', { count: 'exact', head: true }).in('kind', ['opened', 'resized']), L.optional);
    const an = counted(L.anchors, await sr.from(L.anchors).select(L.idCol, { count: 'exact', head: true }), L.optional);
    logCounts.push({ L, ev, an });
  }

  // 2. paged reads
  const rows = await readAllPages((from, to) => sr.from('signal_scores').select(COLS).order('id', { ascending: true }).range(from, to));
  const logs = await readSignalLogs(sr);
  const logOf = new Map(logs.map((lg) => [`${lg.kind}|${lg.signalId}`, lg]));
  // readSignalLogs keeps only anchors of signals with events, so anchors get their own paged read (same readAllPages,
  // so a truncation shows as paged < exact)
  const countRows = [];
  if (scoresCount) countRows.push({ table: 'signal_scores', exact: scoresCount.exact, paged: rows.length });
  for (const { L, ev, an } of logCounts) {
    if (ev) countRows.push({ table: `${L.events} (opened/resized)`, exact: ev.exact, missing: ev.missing,
      paged: logs.filter((lg) => lg.kind === L.kind).reduce((n, lg) => n + lg.events.length, 0) });
    if (an) {
      const anRows = an.missing ? [] : await readAllPages((from, to) => sr.from(L.anchors).select(L.idCol).order(L.idCol, { ascending: true }).range(from, to));
      countRows.push({ table: L.anchors, exact: an.exact, missing: an.missing, paged: anRows.length });
    }
  }
  absorb(checkLogCounts(countRows));

  const { tails, duplicates } = chainTails(rows);
  absorb(checkDuplicates(duplicates));
  const lc = liveCounts(tails);
  Object.assign(totals.qualified, lc.qualified);
  Object.assign(totals.anchor, lc.anchor);
  absorb(checkExclusionCarried(tails));
  const live = new Map([...tails].map(([k, r]) => [k, liveSummary(r)]));
  const liveIds = new Set([...tails.values()].map((r) => Number(r.id)));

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
  notes.push(...evaluated.notes);
  const u = checkUnscored(evaluated, markets, nowMs, scoredAtMax);
  absorb(u);
  totals.qualified.open = u.openByBasis.qualified;
  totals.anchor.open = u.openByBasis.anchor;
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
