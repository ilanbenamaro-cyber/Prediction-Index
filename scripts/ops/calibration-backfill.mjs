// scripts/ops/calibration-backfill.mjs — operator backfill of calibration history (design §5, plan Task 9).
//
//   node scripts/ops/calibration-backfill.mjs [--from 2023-01] [--to 2026-12] [--concurrency 8]      # DRY (default)
//   node scripts/ops/calibration-backfill.mjs [--prod] --apply --from-file .calibration-dry/<name>.jsonl  # write reviewed dry data
//   node scripts/ops/calibration-backfill.mjs [--prod] --apply [--from …] [--to …]                    # fetch + write
//   node scripts/ops/calibration-backfill.mjs [--prod] --recategorize [--apply]                       # tag-mapping change
//
// DRY RUN (default) touches no database at all: samples + ledger rows append to .calibration-dry/<name>.jsonl
// (gitignored) and a re-run resumes from it (processed ids are skipped). Prints running totals and a final bins
// table. `--apply --from-file` writes exactly what was reviewed (dry = applied), then rebuilds bins; the dry run's
// start time becomes the watermark only if that dry run completed.
// Prod writes follow the hard rule: dry-run -> show output -> owner names the action -> --apply (--prod).
// Windows (by event end_date, inclusive bounds; dedupe makes overlaps harmless): with no --from/--to, one
// open-start window (end_date <= 2022-12-31: late resolutions), one per month from CONFIG.startDate to this month,
// one open-end window (events that closed early), then the resolved legs of still-open events.
// Exit (D19): 0 ok · 1 failure/aborted · 2 not run (bad args / env).

import { mkdirSync, existsSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { createPoller } from '../../lib/ingest/poller.mjs';
import { runCalibrationRefresh, rebuildAndWriteBins } from '../../lib/calibration-refresh-run.mjs';
import * as store from '../../lib/calibration-store.mjs';
import { categoryOfTags, CONFIG } from '../../core/calibration/category.js';
import { operatorClients } from '../operator-env.mjs';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d = null) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const die2 = (m) => { console.error(`[calibration-backfill] NOT RUN: ${m}`); process.exit(2); };

const APPLY = flag('--apply');
const PROD = flag('--prod');
const FROM_FILE = opt('--from-file');
const RECAT = flag('--recategorize');
const CONC = Number(opt('--concurrency', '8'));
const month = (s) => (s && /^\d{4}-\d{2}$/.test(s) ? s : null);
const from = month(opt('--from')), to = month(opt('--to'));
if ((opt('--from') && !from) || (opt('--to') && !to)) die2('--from/--to must be YYYY-MM');
if (!(CONC >= 1 && CONC <= 16)) die2('--concurrency must be 1..16');

const target = PROD ? 'prod' : 'dev';
const dryFile = opt('--dry-file', `.calibration-dry/${target}-${from ?? 'all'}-${to ?? 'now'}.jsonl`);

function client() {
  // read-only unless --apply (operator-env mode 'apply'): a dry run cannot write by construction
  const { banner, sr } = operatorClients([...(PROD ? ['--prod'] : []), ...(APPLY ? ['--apply'] : [])],
    { mode: 'apply', label: 'calibration-backfill', allowRpc: ['calibration_aggregates', 'calibration_aggregates_v2', 'calibration_counts'], options: { auth: { persistSession: false } } });
  console.log(`[calibration-backfill] ${banner}`);
  return sr;
}
const bind = (c) => ({
  filterUnprocessed: (ids) => store.filterUnprocessed(ids, c),
  upsertSamples: (s) => store.upsertSamples(s, c),
  recordMarkets: (r) => store.recordMarkets(r, c),
  readAggregates: () => store.readAggregates(c),
  readCounts: () => store.readCalibrationCounts(c),
  writeBins: (b) => store.writeBins(b, c),
  readAggregatesV2: (bands) => store.readAggregatesV2(bands, c),
  readLatestBins: () => store.readLatestBins(c),
  writeBinFlips: (f, meta) => store.writeBinFlips(f, meta, c),
});

const pad = (n) => String(n).padStart(2, '0');
function windows() {
  const start = from ?? CONFIG.startDate.slice(0, 7);
  const now = new Date();
  const end = to ?? `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}`;
  const out = [];
  if (!from) out.push({ source: 'closedEvents', endDateMax: '2022-12-31T23:59:59Z', label: '<=2022' });
  let [y, m] = start.split('-').map(Number);
  const [ey, em] = end.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) {
    const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
    out.push({ source: 'closedEvents', endDateMin: `${y}-${pad(m)}-01T00:00:00Z`, endDateMax: `${ny}-${pad(nm)}-01T00:00:00Z`, label: `${y}-${pad(m)}` });
    y = ny; m = nm;
  }
  if (!to) {
    out.push({ source: 'closedEvents', endDateMin: `${y}-${pad(m)}-01T00:00:00Z`, label: `>=${y}-${pad(m)}` });
    out.push({ source: 'openEvents', label: 'resolved legs of open events' });
  }
  return out;
}

function readJsonl(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function printBins(bins) {
  const cats = [...new Set(bins.map((b) => b.category))];
  console.log('\ncategory       live  unconf  collect   n(markets×horizon)');
  for (const c of cats) {
    const bs = bins.filter((b) => b.category === c);
    const cnt = (s) => bs.filter((b) => b.status === s).length;
    console.log(`${c.padEnd(14)} ${String(cnt('live')).padStart(4)}  ${String(cnt('unconfirmed')).padStart(6)}  ${String(cnt('collecting')).padStart(7)}   ${bs.reduce((a, b) => a + b.n, 0)}`);
  }
  const live = bins.filter((b) => b.status === 'live');
  if (live.length) {
    console.log('\nlive bins (key · n · rate [lo, hi] vs mean price · direction · deff):');
    for (const b of live) console.log(`  ${b.key.padEnd(22)} n=${String(b.n).padStart(6)}  ${b.rate == null ? '—' : `${b.rate.toFixed(3)} [${b.lo.toFixed(3)}, ${b.hi.toFixed(3)}] vs ${b.meanPrice.toFixed(3)}`}  ${b.direction}${b.deff != null ? `  deff ${b.deff.toFixed(2)}` : ''}`);
  }
}

async function rebuildAndWrite(c, watermark) {
  const r = await rebuildAndWriteBins(bind(c), console.error, { nowMs: Date.now(), watermark });
  console.log(`[calibration-backfill] bins ${r.version} written (${r.binsMethod}${r.statusMode ? `, status ${r.statusMode}, ${r.flips.length} flip(s)` : ''}; ${r.sampleCount} samples, ${r.marketCount} markets, watermark ${watermark ?? 'none'})`);
  printBins(r.bins);
}

async function main() {
  // ── recategorize: recompute stored categories from stored tags under the current mapping ──
  if (RECAT) {
    const c = client();
    const changes = [];
    for (let fromRow = 0; ; fromRow += 1000) {
      const { data, error } = await c.from('calibration_markets').select('market_id,tags,category').order('market_id').range(fromRow, fromRow + 999);
      if (error) throw new Error(`read ledger: ${error.message}`);
      for (const r of data) {
        const cat = categoryOfTags(r.tags).category;
        if (cat !== r.category) changes.push({ id: r.market_id, from: r.category, to: cat });
      }
      if (data.length < 1000) break;
    }
    const byPair = {};
    for (const ch of changes) byPair[`${ch.from} -> ${ch.to}`] = (byPair[`${ch.from} -> ${ch.to}`] ?? 0) + 1;
    console.log(`[calibration-backfill] recategorize: ${changes.length} markets change category`, byPair);
    if (!APPLY) { console.log('dry: nothing written (add --apply)'); return 0; }
    for (const ch of changes) {
      for (const t of ['calibration_markets', 'calibration_samples']) {
        const { error } = await c.from(t).update({ category: ch.to }).eq('market_id', ch.id);
        if (error) throw new Error(`update ${t} ${ch.id}: ${error.message}`);
      }
    }
    const latest = await store.readLatestBinsHead(c);
    await rebuildAndWrite(c, latest?.watermark ?? null);
    return 0;
  }

  // ── apply a reviewed dry run ──
  if (APPLY && FROM_FILE) {
    const rows = readJsonl(FROM_FILE);
    if (!rows.length) die2(`${FROM_FILE} is empty or missing`);
    const meta = existsSync(`${FROM_FILE}.meta.json`) ? JSON.parse(readFileSync(`${FROM_FILE}.meta.json`, 'utf8')) : {};
    const c = client();
    const s = bind(c);
    const samples = rows.flatMap((r) => r.samples), ledger = rows.flatMap((r) => r.ledger);
    console.log(`[calibration-backfill] applying ${samples.length} samples / ${ledger.length} ledger rows from ${FROM_FILE}`);
    for (let i = 0; i < samples.length; i += 5000) await s.upsertSamples(samples.slice(i, i + 5000));
    for (let i = 0; i < ledger.length; i += 5000) await s.recordMarkets(ledger.slice(i, i + 5000));
    const watermark = meta.status === 'complete' && !meta.from && !meta.to && !(meta.historyErrors > 0) ? meta.startedAt : null;
    if (!watermark) console.warn('[calibration-backfill] no watermark written: the dry run was partial, a sub-range, or had history errors (the daily refresh refuses until a full clean backfill exists)');
    await rebuildAndWrite(c, watermark);
    return 0;
  }

  // ── walk + fetch (dry by default) ──
  const walks = windows();
  console.log(`[calibration-backfill] ${APPLY ? 'APPLY' : 'DRY'} · ${walks.length} walks (${walks[0].label} … ${walks.at(-1).label}) · concurrency ${CONC}`);
  let sink = null;
  if (!APPLY) {
    mkdirSync('.calibration-dry', { recursive: true });
    const prior = readJsonl(dryFile);
    const ids = new Set(prior.flatMap((r) => r.ledger.map((l) => l.market_id)));
    const all = prior.flatMap((r) => r.samples);
    console.log(`[calibration-backfill] dry file ${dryFile}: resuming with ${ids.size} processed markets`);
    sink = {
      has: (id) => ids.has(id),
      write: async ({ samples, ledger }) => {
        if (!ledger.length) return;
        appendFileSync(dryFile, `${JSON.stringify({ samples, ledger })}\n`);
        for (const l of ledger) ids.add(l.market_id);
        all.push(...samples);
      },
      samples: () => all,
    };
  }
  const c = APPLY ? client() : null;
  const ingest = createPoller({ userAgent: 'prediction-index/1.0 (calibration-backfill)' });
  const startedAt = new Date().toISOString();
  let last = 0;
  const summary = await runCalibrationRefresh(
    { ingest, store: c ? bind(c) : {}, log: console.log },
    {
      walks, budgetMs: Infinity, concurrency: CONC, dryRun: !APPLY, sink, advanceWatermark: !from && !to,
      onProgress: (s) => {
        if (Date.now() - last < 15_000) return;
        last = Date.now();
        console.log(`  … ${Math.round(s.ms / 1000)} s · events ${s.events} · markets ${s.markets} · eligible ${s.eligible} · fetched ${s.fetched} · sampled ${s.sampled} · samples ${s.samples} · errors ${s.historyErrors}`);
      },
    },
  );
  if (!APPLY) writeFileSync(`${dryFile}.meta.json`, JSON.stringify({ startedAt, status: summary.status, from, to, historyErrors: summary.historyErrors }, null, 2));
  const { bins, ...rest } = summary;
  console.log('\n[calibration-backfill] summary', JSON.stringify(rest, null, 2));
  if (bins) printBins(bins);
  else if (summary.status !== 'aborted') printBins([...(await store.readLatestBins(c)).bins.values()]);
  return summary.status === 'aborted' ? 1 : 0;
}

main().then((code) => process.exit(code)).catch((e) => { console.error('[calibration-backfill] FAILED', e?.message ?? e); process.exit(1); });
