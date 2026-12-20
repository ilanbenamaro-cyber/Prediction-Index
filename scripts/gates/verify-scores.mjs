// scripts/gates/verify-scores.mjs — READ-ONLY gate for the signal record (phase 3, spec §10; ruling R10).
//
//   node scripts/gates/verify-scores.mjs           # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
//   node scripts/gates/verify-scores.mjs --prod    # prod (.env.prod)
//
// Checks: every live signal_scores row re-fetched from gamma, re-hashed and replayed with scoreSignal (mismatch =
// fail; gamma changed since scoring = "resolution changed — correction needed"); every row's stored hash is the hash
// of its stored legs; excluded rows are not replayed for status but any numbers must equal the fresh score, and a
// pre-resolution exclusion carries the empty-legs hash; the scored event really is the earliest qualifying one (anchor
// seq for basis anchor; an anchor row of a signal that later qualified is history); an anchor-basis exclusion
// carried to the qualified live row (exclusion is per signal); gamma metadata changed with an identical outcome is
// AMBER; a signal with events but no anchor and no qualifying event fails (D20); no duplicate live rows; no candidate with all legs settled left unscored > 24 h after its
// newest leg closed (ruling R7); awaiting (closed > 7 days, not settled) listed AMBER, never a failure.
// Display rows (migration 0024): every signal_score_display row equals buildDisplay of its score (stored legs + the
// scored event's payload); record_counts() equals the JS reference (lib/record-display.mjs recordCounts) over the same
// log — on a mismatch the events/scores appended since are read (keyset continuation) and the RPC is asked again (2x).
// Score rows without a display row are listed (back-fill progress), not failures.
// Reads (audit DQ P0-5): the event logs are read LIGHT and by KEYSET (seq > last, order by seq, limit 1000; only the
// isCounted fields); full payloads are fetched by seq ONLY for the scored events and the candidates' chosen events.
// Count cross-check: count:'exact' on signal_scores, the opened/resized events and the anchors (edge + calibration) is
// taken FIRST, before any paged read; each paged total must be >= its count. These tables only grow while the gate
// runs (the minute scan appends events and anchors, the hourly scorer inserts scores), so a strict compare would
// false-FAIL; a truncated read still fails (paged < exact). Insert-only tables never shift a page start past an
// unread row (an insert can only make a later page re-read a row), so >= is sound.
// No writes anywhere: the client is wrapped by readOnlyGuard (always on; rpc limited to the read-only record_counts),
// and gamma is only read (public GET). The Supabase response bytes and the run time are printed (budget: < 15 MiB, < 60 s).
// Final line: "PASS (qualified: N scored, V void, X excluded, O open · anchor: N scored, V void, X excluded, O open,
// A awaiting)" or "FAIL (...)".
// Exit (D19): 0 all passed · 1 real failure · 2 not run by design (env / tables missing) + recipe. When only the 0024
// objects are missing, everything else is still checked: a failure exits 1, otherwise exit 2 with the 0024 recipe.

import { gzipSync } from 'node:zlib';
import { operatorClients } from '../operator-env.mjs';
import { classifyProbe } from '../../lib/verify-edges-checks.mjs';
import { readSignalLogsLight, readSignalLogsAfter, readFullPayloads, chainTails, liveSummary, scoreKey } from '../../lib/record-store.mjs';
import { keysetAll, readDisplays, readDisplayIds, readRecordCounts, DISPLAY_TABLE } from '../../lib/record-display-store.mjs';
import { recordCounts } from '../../lib/record-display.mjs';
import { selectCandidates } from '../../lib/score-run.mjs';
import { createPoller } from '../../lib/ingest/poller.mjs';
import {
  checkScoreRow,
  checkQualifying,
  checkUnscored,
  awaitingList,
  checkDuplicates,
  liveCounts,
  legMarketIds,
  summaryLine,
  evaluateCandidates,
  checkLogCounts,
  checkExclusionCarried,
  checkDisplays,
  diffCounts,
} from '../../lib/verify-scores-checks.mjs';

const T0 = Date.now();
const TABLES = ['signal_scores', 'edge_events', 'edge_anchors'];
const COLS =
  'id, kind, signal_id, basis, event_seq, status, reason, legs, resolution_sha256, shares, cost, fees, paid, pnl, ret, promised_met, won, scored_at, supersedes';
const RECIPE_0024 =
  'recipe: apply supabase/migrations/0024_signal_score_display.sql in the Supabase SQL editor for this project ' +
  "(it ends with `notify pgrst, 'reload schema';`), then re-run.";

// Supabase response bytes (decoded body = an upper bound of the wire; plus its gzip size ≈ the wire, since fetch asks
// for gzip), for the < 15 MiB budget. Gamma goes through its own fetch (not counted).
const meter = { bytes: 0, gzip: 0, reqs: 0 };
const phases = [];
let phaseAt = { t: Date.now(), b: 0 };
const phase = (name) => {
  const now = { t: Date.now(), b: meter.bytes };
  phases.push(`${name} ${((now.b - phaseAt.b) / 1048576).toFixed(2)} MiB ${((now.t - phaseAt.t) / 1000).toFixed(1)} s`);
  phaseAt = now;
};
const metered = async (input, init) => {
  const res = await fetch(input, init);
  const buf = await res.arrayBuffer();
  meter.bytes += buf.byteLength;
  meter.gzip += buf.byteLength ? gzipSync(Buffer.from(buf)).length : 0;
  meter.reqs++;
  return new Response(res.status === 204 || res.status === 205 || res.status === 304 ? null : buf, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
};

const { url, banner, sr } = operatorClients(process.argv.slice(2), { label: 'verify-scores', allowRpc: ['record_counts'], fetch: metered });
console.log(`[verify-scores] ${banner}`);
console.log('[verify-scores] read-only: selects only (lib/read-only-client.mjs guard; rpc: record_counts only), gamma GET only');

// exit 2 ONLY for a genuinely missing table; any other probe error is a real failure (exit 1) with the URL.
const absent = [],
  probeErrors = [];
for (const t of [...TABLES, DISPLAY_TABLE]) {
  const { error, status } = await sr.from(t).select('*').limit(0);
  const kind = classifyProbe({ error, status });
  if (kind === 'missing') absent.push(t);
  else if (kind === 'error') probeErrors.push(`${t}: HTTP ${status ?? '?'} ${error.code ?? ''} ${error.message} (url ${url})`);
}
const displayAbsent = absent.includes(DISPLAY_TABLE);
const coreAbsent = absent.filter((t) => t !== DISPLAY_TABLE);
if (coreAbsent.length) {
  const edgeTables = coreAbsent.some((t) => t !== 'signal_scores');
  console.error(
    `[verify-scores] NOT RUN: missing table(s): ${coreAbsent.map((t) => `public.${t}`).join(', ')}\n  recipe: apply ` +
      `${edgeTables ? 'supabase/migrations/0017_edges.sql (edge log) and ' : ''}supabase/migrations/0021_signal_scores.sql in the ` +
      "Supabase SQL editor for this project, then `notify pgrst, 'reload schema';`, then re-run.",
  );
  process.exit(2);
}
if (probeErrors.length) {
  console.error(`[verify-scores] FAIL: probe errors:\n  ${probeErrors.join('\n  ')}`);
  process.exit(1);
}

const failures = [];
const notes = [];
const amber = [];
const notRun = [];
if (displayAbsent) notRun.push(`display checks: public.${DISPLAY_TABLE} missing`);
const absorb = (r) => {
  failures.push(...r.failures);
  notes.push(...(r.notes ?? []));
  amber.push(...(r.amber ?? []));
};
const nowMs = Date.now();
const totals = {
  qualified: { scored: 0, void: 0, excluded: 0, open: 0 },
  anchor: { scored: 0, void: 0, excluded: 0, open: 0 },
  awaiting: 0,
};

try {
  // 1. every exact count first (tables only grow during the run; compare paged >= exact afterwards)
  const LOGS = [
    { kind: 'edge', events: 'edge_events', anchors: 'edge_anchors', idCol: 'edge_id', optional: false },
    { kind: 'calibration', events: 'calibration_events', anchors: 'calibration_anchors', idCol: 'signal_id', optional: true },
  ];
  const counted = (table, res, optional) => {
    const missing = optional && !!res.error && classifyProbe({ error: res.error }) === 'missing';
    if (res.error && !missing) {
      failures.push(`${table} exact count: ${res.error.message}`);
      return null;
    }
    return { exact: res.count, missing };
  };
  const scoresCount = counted('signal_scores', await sr.from('signal_scores').select('id', { count: 'exact', head: true }), false);
  const logCounts = [];
  for (const L of LOGS) {
    const ev = counted(L.events, await sr.from(L.events).select('seq', { count: 'exact', head: true }).in('kind', ['opened', 'resized']), L.optional);
    const an = counted(L.anchors, await sr.from(L.anchors).select(L.idCol, { count: 'exact', head: true }), L.optional);
    logCounts.push({ L, ev, an });
  }

  phase('probes+counts');
  // 2. keyset reads: full score rows (legs are replayed), light logs (isCounted fields only), display rows
  const rows = await keysetAll(sr, 'signal_scores', 'id', COLS);
  phase('scores');
  let { logs, lastSeq } = await readSignalLogsLight(sr);
  phase('light log');
  const displays = displayAbsent ? null : await readDisplays(sr);
  const countRows = [];
  if (scoresCount) countRows.push({ table: 'signal_scores', exact: scoresCount.exact, paged: rows.length });
  for (const { L, ev, an } of logCounts) {
    if (ev)
      countRows.push({
        table: `${L.events} (opened/resized)`,
        exact: ev.exact,
        missing: ev.missing,
        paged: logs.filter((lg) => lg.kind === L.kind).reduce((n, lg) => n + lg.events.length, 0),
      });
    if (an) {
      const anRows = an.missing ? [] : await keysetAllText(sr, L.anchors, L.idCol);
      countRows.push({ table: L.anchors, exact: an.exact, missing: an.missing, paged: anRows.length });
    }
  }
  absorb(checkLogCounts(countRows));
  phase('displays+anchors');

  // 3. record_counts() vs the JS reference over the same light log (before payloads are patched in)
  if (displays) {
    let scoreKeys = rows.map((r) => ({ id: r.id, kind: r.kind, signal_id: r.signal_id, basis: r.basis }));
    let displayIds = new Set(displays.keys());
    let diff = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      let rpc;
      try {
        rpc = await readRecordCounts(sr);
      } catch (e) {
        if (e?.displayMissing) {
          notRun.push('record_counts() missing');
          diff = null;
          break;
        }
        throw e;
      }
      diff = diffCounts(rpc, recordCounts(logs, scoreKeys, displayIds));
      if (!diff.length) {
        notes.push(
          `record_counts() = JS reference (open ${rpc.edgeOpen} edge / ${rpc.calibrationOpen} calibration, not counted ${rpc.notCountedLogged}, missing display ${rpc.missingDisplay}, counted with anchor ${rpc.countedAnchorKeys.length})${attempt ? ` after ${attempt} continuation read(s)` : ''}`,
        );
        break;
      }
      // the scan / scorer wrote meanwhile: read what was appended since, then ask again
      ({ logs, lastSeq } = await readSignalLogsAfter(logs, lastSeq, sr));
      const lastId = scoreKeys.reduce((m, r) => Math.max(m, Number(r.id)), 0);
      scoreKeys = [...scoreKeys, ...(await keysetAll(sr, 'signal_scores', 'id', 'id, kind, signal_id, basis', { filter: (q) => q.gt('id', lastId) }))];
      displayIds = await readDisplayIds(sr);
    }
    if (diff?.length) failures.push(`record_counts() != JS reference after 2 continuation reads: ${diff.join('; ')}`);
  }

  phase('record_counts');
  const { tails, duplicates } = chainTails(rows);
  absorb(checkDuplicates(duplicates));
  const lc = liveCounts(tails);
  Object.assign(totals.qualified, lc.qualified);
  Object.assign(totals.anchor, lc.anchor);
  absorb(checkExclusionCarried(tails));
  const live = new Map([...tails].map(([k, r]) => [k, liveSummary(r)]));
  const liveIds = new Set([...tails.values()].map((r) => Number(r.id)));

  // 4. full payloads ONLY for the scored events and the candidates' chosen events (selectCandidates reads only the
  //    isCounted fields + anchors, so it picks the same events from the light log); patched into the log in place
  const logOf = new Map(logs.map((lg) => [`${lg.kind}|${lg.signalId}`, lg]));
  const { candidates } = selectCandidates(logs, live);
  const want = { edge: new Set(), calibration: new Set() };
  for (const r of rows) want[r.kind]?.add(Number(r.event_seq));
  for (const c of candidates) want[c.kind]?.add(Number(c.eventSeq));
  const have = new Set(logs.flatMap((lg) => lg.events.map((e) => `${lg.kind}|${e.seq}`)));
  const full = await readFullPayloads(
    {
      edge: [...want.edge].filter((q) => have.has(`edge|${q}`)),
      calibration: [...want.calibration].filter((q) => have.has(`calibration|${q}`)),
    },
    sr,
  );
  phase('full payloads');
  for (const lg of logs) {
    const m = full[lg.kind];
    for (const e of lg.events) if (m?.has(e.seq)) e.payload = m.get(e.seq);
  }
  notes.push(
    `light log: ${logs.reduce((n, lg) => n + lg.events.length, 0)} event(s) of ${logs.length} signal(s); full payloads for ${full.edge.size + full.calibration.size} event(s) (${rows.length} score row(s), ${candidates.length} candidate(s))`,
  );

  const payloadOf = (row) => {
    const e = logOf.get(`${row.kind}|${row.signal_id}`)?.events.find((x) => x.seq === Number(row.event_seq));
    return e && full[row.kind]?.has(e.seq) ? e.payload : null;
  };

  // gamma: every leg of every live row's scored event + every candidate's legs (one batched read)
  const ids = new Set();
  for (const r of tails.values()) for (const id of legMarketIds(r.kind, payloadOf(r))) ids.add(id);
  for (const c of candidates) for (const id of legMarketIds(c.kind, full[c.kind]?.get(c.eventSeq))) ids.add(id);
  const markets = ids.size ? await createPoller({ userAgent: 'prediction-index/1.0 (verify-scores)' }).getClosedMarkets([...ids]) : new Map();
  notes.push(`gamma: ${markets.size} of ${ids.size} leg market(s) closed`);
  phase('gamma');

  let scoredAtMax = null;
  for (const r of rows) {
    if (r.scored_at && (!scoredAtMax || Date.parse(r.scored_at) > Date.parse(scoredAtMax))) scoredAtMax = r.scored_at;
    const lg = logOf.get(`${r.kind}|${r.signal_id}`);
    if (!lg) {
      failures.push(`${scoreKey(r.kind, r.signal_id, r.basis)} #${r.id}: no event log for this signal`);
      continue;
    }
    absorb(checkQualifying(r, lg.events, lg.anchorSeq));
    absorb(checkScoreRow(r, payloadOf(r), markets, { superseded: !liveIds.has(Number(r.id)) }));
  }
  notes.push(`${rows.length} score row(s) checked (${tails.size} live, ${rows.length - tails.size} superseded): hash, qualifying event, replay`);

  if (displays) {
    const d = checkDisplays(rows, displays, payloadOf);
    absorb(d);
    if (d.missing) amber.push(`${d.missing} score row(s) have no display row yet (the /api/score back-fill fills up to 300 per run)`);
  }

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

/** text-keyed anchors (edge_id / signal_id) by keyset on that column */
async function keysetAllText(client, table, col) {
  const out = [];
  for (let last = null; ;) {
    let q = client.from(table).select(col);
    if (last != null) q = q.gt(col, last);
    const { data, error } = await q.order(col, { ascending: true }).limit(1000);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) return out;
    last = data[data.length - 1][col];
  }
}

for (const n of notes) console.log(`  ok   ${n}`);
for (const a of amber) console.log(`  INFO ${a}`);
for (const f of failures) console.log(`  FAIL ${f}`);
for (const n of notRun) console.log(`  NOT RUN ${n}`);
phase('checks');
console.log(`  phases: ${phases.join(' · ')}`);
const secs = (Date.now() - T0) / 1000;
console.log(
  `  read: supabase ${(meter.bytes / 1048576).toFixed(2)} MiB decoded (gzip ${(meter.gzip / 1048576).toFixed(2)} MiB) in ${meter.reqs} request(s) · ${secs.toFixed(1)} s · rss ${(process.memoryUsage().rss / 1048576).toFixed(0)} MiB`,
);
console.log(`\n${summaryLine({ failures, ...totals })}`);
if (failures.length) process.exit(1);
if (notRun.length) {
  console.error(`[verify-scores] NOT RUN (partly): ${notRun.join('; ')}\n  ${RECIPE_0024}`);
  process.exit(2);
}
process.exit(0);
