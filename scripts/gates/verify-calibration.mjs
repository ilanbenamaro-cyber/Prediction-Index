// scripts/gates/verify-calibration.mjs — READ-ONLY gate for calibration (phase 2). No writes anywhere, dev or prod.
//
//   node scripts/gates/verify-calibration.mjs                 # dev (shell env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
//   node scripts/gates/verify-calibration.mjs --prod          # prod (.env.prod)
//   node scripts/gates/verify-calibration.mjs [--prod] --crosscheck   # + our resolved markets vs the outcome parser
//
// Checks: latest bins == rebuild from the SQL aggregates; RPC aggregates == JS aggregates over every sample (paged,
// stable order) and count:'exact' == paged == stored sample_count; every sample has a ledger row and every
// category equals the current tag mapping; the stored universe's cal points at a stored bins version with the
// same live keys; every calibration_current signal validates, re-hashes its books and replays from its own books +
// bin + feeInfo, on a bin live in its version; every opened signal id has an earliest-seq anchor with bins_version;
// AGE (PR 1.6): RED when the latest bins' built_at OR the newest calibration_markets.processed_at is > 30 h old
// (lib/calibration-age.mjs; the same rule as plausibility R16). MONTHLY REVIEW (PR 4.1): from the 2nd 06:00 UTC, RED when
// v2 was live before this month began and no v2 bins build happened on the 1st (checkMonthlyReview).
// CALIBRATION V2 (PR 4.1, migration 0032): when the v2 RPC exists, its aggregates must equal the JS twin
// (aggregateSamplesV2) over every sample, a v2 latest bins row must rebuild from them, its status basis must follow
// the monthly rule against the previous bins row (checkStatusPlan), and its calibration_bin_flips rows must be exactly
// the implied flips (checkFlips). A v2 latest with the RPC missing fails; a v1 latest with the RPC missing is a note
// (0032 not applied yet: deploy order).
// --crosscheck: (a) JS vs SQL for calibration v2 — the v2 RPC MUST exist and equal the JS twin (missing = failure);
// (b) each markets row with resolution_status='resolved' -> gamma event by slug -> Yes/No counts from the
// calibration outcome parser must equal our stored settled counts; zero comparable -> not run.
// Final line: "PASS (...)" or "FAIL (...)". Exit (D19): 0 all passed · 1 real failure · 2 not run by design + recipe.

import { operatorClients } from '../operator-env.mjs';
import { requestJson, HttpError } from '../../lib/ingest/http.mjs';
import { decodeUniverse, decodeCal } from '../../lib/universe-codec.mjs';
import { isMissingTable } from '../../lib/edges-store.mjs';
import { readAllPages } from '../../lib/db/postgrest.mjs';
import { readAggregates, readAggregatesV2, readLatestBins, readPreviousBins, readBins, readBinFlips, sampleFromRow } from '../../lib/calibration-store.mjs';
import { CONFIG, isV2Knobs } from '../../core/calibration/category.js';
import { classifyProbe } from '../../lib/verify-edges-checks.mjs';
import { checkCalibrationAge } from '../../lib/calibration-age.mjs';
import { outcomeOf, isYesNoExact } from '../../core/calibration/sample.js';
import {
  checkBinsVersion,
  checkAggregates,
  checkAggregatesV2,
  checkStatusPlan,
  checkFlips,
  checkMonthlyReview,
  checkCounts,
  checkCategories,
  checkUniverseCal,
  checkSignal,
  checkCalAnchors,
  crosscheckEvent,
  summaryLine,
} from '../../lib/verify-calibration-checks.mjs';

const TABLES = ['calibration_markets', 'calibration_samples', 'calibration_bins', 'calibration_current', 'calibration_events', 'calibration_anchors'];
const argv = process.argv.slice(2);
const { banner, sr: c } = operatorClients(argv.includes('--prod') ? ['--prod'] : [], {
  label: 'verify-calibration',
  allowRpc: ['calibration_aggregates', 'calibration_aggregates_v2'],
});
console.log(`[verify-calibration] ${banner} (read-only)`);

const absent = [],
  probeErrors = [];
for (const t of TABLES) {
  const { error, status } = await c.from(t).select('*').limit(0);
  const kind = classifyProbe({ error, status });
  if (kind === 'missing') absent.push(t);
  else if (kind === 'error') probeErrors.push(`${t}: HTTP ${status ?? '?'} ${error.code ?? ''} ${error.message}`);
}
if (absent.length) {
  console.error(
    `[verify-calibration] NOT RUN: missing table(s): ${absent.join(', ')}\n  recipe: apply supabase/migrations/0020_calibration.sql in the SQL editor, then re-run.`,
  );
  process.exit(2);
}
if (probeErrors.length) {
  console.error('[verify-calibration] FAIL (table probe)\n  ' + probeErrors.join('\n  '));
  process.exit(1);
}

const failures = [],
  notes = [];
const take = (r) => {
  failures.push(...r.failures);
  notes.push(...(r.notes ?? []));
};
const page = (table, cols, order) =>
  readAllPages((from, to) => {
    let q = c.from(table).select(cols);
    for (const o of order) q = q.order(o, { ascending: true });
    return q.range(from, to);
  });

const latest = await readLatestBins(c);
if (!latest) {
  console.error(
    '[verify-calibration] NOT RUN: no calibration_bins yet\n  recipe: node scripts/ops/calibration-backfill.mjs (dry) → review → --apply --from-file …, then re-run.',
  );
  process.exit(2);
}
// age first: a stalled refresh is the failure this gate missed for 7 days (DQ P0-4)
const { data: newest, error: nErr } = await c.from('calibration_markets').select('processed_at').order('processed_at', { ascending: false }).limit(1);
if (nErr) failures.push(`newest processed_at: ${nErr.message}`);
else take(checkCalibrationAge({ binsBuiltAt: latest.builtAt, newestProcessedAt: newest?.[0]?.processed_at ?? null, now: Date.now() }));

const aggs = await readAggregates(c);
let v2Missing = null;
const aggsV2 = await readAggregatesV2(CONFIG.bands, c, (m) => {
  v2Missing = m;
});
const latestIsV2 = isV2Knobs(latest.config);
if (aggsV2 === null) {
  if (latestIsV2) failures.push(`calibration v2: latest bins ${latest.version} are v2 but the v2 RPC is missing (${v2Missing})`);
  else notes.push('calibration v2 RPC missing (migration 0032 not applied): v1 bins checked with v1 rules');
}
take(checkBinsVersion({ latest, aggs, aggsV2 }));
if (latestIsV2) {
  const previous = await readPreviousBins(c);
  take(checkStatusPlan(latest, previous));
  const { error: fErr } = await c.from('calibration_bin_flips').select('id').limit(0);
  if (fErr) failures.push(`calibration_bin_flips: ${fErr.code ?? ''} ${fErr.message} (apply migration 0032)`);
  else take(checkFlips(latest, previous, await readBinFlips(latest.version, c)));
}
{
  // a missed monthly review is RED from the 2nd 06:00 UTC (checkMonthlyReview)
  const now = Date.now();
  const d = new Date(now);
  const monthStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
  const dayAfter = new Date(Date.parse(monthStart) + 86_400_000).toISOString();
  const before = await c.from('calibration_bins').select('version').lt('built_at', monthStart).not('config->>methodologyVersion', 'is', null).limit(1);
  const day1 = await c
    .from('calibration_bins')
    .select('version,built_at')
    .gte('built_at', monthStart)
    .lt('built_at', dayAfter)
    .not('config->>methodologyVersion', 'is', null);
  if (before.error || day1.error) failures.push(`monthly review read: ${(before.error ?? day1.error).message}`);
  else take(checkMonthlyReview({ now, latestIsV2, v2BeforeMonth: before.data.length > 0, reviewBuilds: day1.data }));
}

const sampleRows = await page('calibration_samples', '*', ['market_id', 'horizon']);
const samples = sampleRows.map(sampleFromRow);
const { count: exact, error: cErr } = await c.from('calibration_samples').select('*', { count: 'exact', head: true });
if (cErr) failures.push(`count samples: ${cErr.message}`);
take(checkAggregates(aggs, samples));
if (aggsV2 !== null) take(checkAggregatesV2(aggsV2, samples));
else if (argv.includes('--crosscheck')) failures.push(`crosscheck v2 (JS vs SQL): NOT RUN — the v2 RPC is missing (${v2Missing}); apply migration 0032`);
take(checkCounts({ exact, paged: samples.length, stored: latest.sampleCount }));
const ledger = await page('calibration_markets', 'market_id,tags,category', ['market_id']);
take(checkCategories(ledger, samples));

// universe cal
const { data: ptr, error: pErr } = await c.from('scan_universe').select('version,sha256,chunk_count').eq('id', 1).maybeSingle();
if (pErr) failures.push(`universe pointer: ${pErr.message}`);
else if (ptr?.version) {
  try {
    // sharded layout (0030): the cal row for the universe (manifest) version; no table / no row -> the combined chunks' own cal
    const calRow = await c.from('scan_universe_cal').select('version,sha256,data').eq('universe_version', ptr.version).maybeSingle();
    if (calRow.error && !isMissingTable(calRow.error)) throw new Error(`scan_universe_cal: ${calRow.error.message}`);
    let dec;
    if (!calRow.error && calRow.data) {
      dec = decodeCal(calRow.data);
      notes.push(`universe cal from scan_universe_cal (cal ${calRow.data.version})`);
    } else {
      notes.push(
        calRow.error
          ? 'scan_universe_cal missing (0030 not applied): cal read from the chunks'
          : 'no scan_universe_cal row for the live version: cal read from the chunks (combined layout)',
      );
      const rows = await readAllPages((from, to) => c.from('scan_universe_chunks').select('idx,data').eq('version', ptr.version).order('idx').range(from, to));
      if (rows.length !== ptr.chunk_count) throw new Error(`${rows.length} chunks, pointer says ${ptr.chunk_count} (a sharded universe needs its cal row)`);
      dec = decodeUniverse({ chunks: rows.map((r) => r.data), sha256: ptr.sha256 });
    }
    take(checkUniverseCal(dec.cal ?? null, dec.cal ? await readBins(dec.cal.binsVersion, c) : null, dec.calSuppressed ?? null));
  } catch (e) {
    failures.push(`universe decode: ${e.message}`);
  }
} else notes.push('no universe stored');

// signals
const current = await page('calibration_current', 'id,signal,logged_signal', ['id']);
const binsCache = new Map();
for (const r of current) {
  const v = r.signal?.binsVersion;
  if (v && !binsCache.has(v)) binsCache.set(v, await readBins(v, c));
  take(checkSignal(r.signal, { binsOfVersion: binsCache.get(v) ?? null, rowId: r.id }));
  if (!r.logged_signal) failures.push(`signal ${r.id}: logged_signal is null`);
}
const events = await page('calibration_events', 'seq,signal_id,kind', ['seq']);
const anchors = await page('calibration_anchors', 'signal_id,opened_seq,bins_version', ['signal_id']);
take(checkCalAnchors(events, anchors));

// cross-check our own resolved markets
if (argv.includes('--crosscheck')) {
  const withOutcome = await readAllPages((from, to) =>
    c.from('markets').select('id,resolved_outcome').eq('resolution_status', 'resolved').order('id').range(from, to),
  );
  const tally = { agree: 0, disagree: 0, not_comparable: 0 };
  for (const m of withOutcome) {
    let body = null; // a non-2xx answer reads as "no event" (as before); a network/JSON failure still throws
    try {
      body = await requestJson(fetch, 'gamma /events', `https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(m.id)}`, {
        headers: { 'User-Agent': 'prediction-index/1.0 (verify-calibration)' },
      });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
    }
    const r = crosscheckEvent(m.resolved_outcome, body?.[0]?.markets ?? [], outcomeOf, isYesNoExact);
    tally[r.status]++;
    if (r.status === 'disagree') failures.push(`crosscheck: ${m.id} ours ${JSON.stringify(r.ours)} vs parsed ${JSON.stringify(r.parsed)}`);
  }
  notes.push(`crosscheck: ${withOutcome.length} resolved markets · ${JSON.stringify(tally)}`);
  if (tally.agree + tally.disagree === 0) {
    console.error('[verify-calibration] crosscheck NOT RUN: no comparable resolved market');
    for (const n of notes) console.log(`  · ${n}`);
    process.exit(2);
  }
}

for (const n of notes) console.log(`  · ${n}`);
for (const f of failures) console.error(`  ✖ ${f}`);
console.log(summaryLine({ failures, signals: current.length, samples: samples.length, version: latest.version }));
process.exit(failures.length ? 1 : 0);
