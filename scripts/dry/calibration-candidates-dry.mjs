// scripts/dry/calibration-candidates-dry.mjs — READ-ONLY dry candidate pass (design §7, plan Task 9 step 7).
//
//   node scripts/dry/calibration-candidates-dry.mjs --bins-file .calibration-dry/<name>.jsonl   # bins from a dry run (no DB)
//   node scripts/dry/calibration-candidates-dry.mjs [--prod]                                    # bins = latest stored version
//   node scripts/dry/calibration-candidates-dry.mjs [--prod] --v2-from-samples                  # bins = calibration v2 built
//        in JS (aggregateSamplesV2 → buildBinsV2, baseline status) from the stored samples: the "after" of PR 4.1 on a
//        database without the 0032 RPC. Pages every sample (6 narrow columns); read-only.
//
// Walks the live universe, picks candidates from gamma quotes, fetches their real books and runs the signal
// detector exactly as the minute scan would. Writes nothing anywhere. Prints how many rows the list would show,
// the extra book tokens and fetch time (against the scan's headroom), and how many signals sit on the side
// OPPOSITE their bin's measured direction (owner open question 1).
// Exit (D19): 0 ran · 1 failure · 2 not run (no bins).

import { readFileSync, existsSync } from 'node:fs';
import { createPoller } from '../../lib/ingest/poller.mjs';
import { feeFnFromSchedule } from '../../lib/ingest/fees.mjs';
import * as store from '../../lib/calibration-store.mjs';
import { aggregateSamplesV2, buildBinsV2, liveBinsOf, inTailsV2 } from '../../core/calibration/bins.js';
import { CONFIG, ratingConfigOf, ownerKnobs } from '../../core/calibration/category.js';
import { readAllPages } from '../../lib/screener-format.mjs';
import { findCandidates } from '../../core/calibration/candidates.js';
import { detectCalibration } from '../../core/calibration/signal.js';
import { validateSignal } from '../../core/calibration/validate.js';
import { operatorClients } from '../operator-env.mjs';

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const binsFile = opt('--bins-file');

const binsV2 = (samples) => {
  const { version, bins } = buildBinsV2(aggregateSamplesV2(samples), CONFIG, { mode: 'baseline', held: null });
  return { version, bins, config: ownerKnobs(CONFIG) };
};

async function loadBins() {
  if (binsFile) {
    if (!existsSync(binsFile)) return null;
    const samples = readFileSync(binsFile, 'utf8').split('\n').filter(Boolean).flatMap((l) => JSON.parse(l).samples);
    const b = binsV2(samples);
    return { ...b, version: `dry-${b.version}` };
  }
  const { banner, sr: c } = operatorClients(argv.includes('--prod') ? ['--prod'] : [], { label: 'cal-candidates-dry' });
  console.log(`[cal-candidates-dry] ${banner} (read-only)`);
  if (argv.includes('--v2-from-samples')) {
    const rows = await readAllPages((from, to) => c.from('calibration_samples')
      .select('market_id,horizon,category,split,price,outcome,anchor_date').order('market_id').order('horizon').range(from, to));
    const samples = rows.map((r) => ({ category: r.category, horizon: r.horizon, split: r.split, price: Number(r.price), outcome: Number(r.outcome), anchorDate: r.anchor_date }));
    const tails = samples.filter((x) => inTailsV2(x.price)).length;
    console.log(`[cal-candidates-dry] v2 from ${samples.length} stored samples (${tails} in the tails, excluded)`);
    const b = binsV2(samples);
    return { ...b, version: `js-v2-${b.version}` };
  }
  const b = await store.readLatestBins(c);
  return b && { version: b.version, bins: [...b.bins.values()], config: b.config };
}

const q = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] : null);

async function main() {
  const b = await loadBins();
  if (!b) { console.error('[cal-candidates-dry] NOT RUN: no bins (run the backfill dry run first, or pass --bins-file)'); return 2; }
  const liveBins = liveBinsOf(b.bins);
  const cfg = ratingConfigOf(b.config);
  console.log(`[cal-candidates-dry] bins ${b.version} (${cfg.methodologyVersion ? `calibration v${cfg.methodologyVersion}` : 'calibration v1'}, ${cfg.bands.length - 1} bands): ${Object.keys(liveBins).length} live`);
  for (const x of b.bins.filter((y) => y.status === 'live')) {
    console.log(`  live ${x.key.padEnd(20)} n=${x.n} rate ${x.rate?.toFixed(4)} [${x.lo?.toFixed(4)}, ${x.hi?.toFixed(4)}] mean ${x.meanPrice?.toFixed(4)} ${x.direction}${x.deff != null ? ` deff ${x.deff.toFixed(2)} (train ${x.train?.deff?.toFixed(2)}, test ${x.test?.deff?.toFixed(2)})` : ''}`);
  }
  const ingest = createPoller({ userAgent: 'prediction-index/1.0 (calibration-dry)' });
  let t = Date.now();
  const events = await ingest.listUniverse();
  const walkMs = Date.now() - t;
  const feeOf = new Map();
  for (const ev of events) for (const m of ev.markets) feeOf.set(String(m.id), { feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule });
  const now = Date.now();
  const r = findCandidates(events, liveBins, {
    now, feeFnOfMarket: (m) => feeFnFromSchedule({ feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule }), feeIndexOf: () => 0,
  }, cfg);
  const tokens = [...new Set(r.candidates.flatMap((c) => [String(c.yesToken), String(c.noToken)]))];
  t = Date.now();
  const books = await ingest.getBooks(tokens);
  const booksMs = Date.now() - t;
  const signals = [];
  let invalid = 0;
  for (const c of r.candidates) {
    const info = feeOf.get(c.marketId);
    const fn = feeFnFromSchedule(info);
    for (const s of detectCalibration(c, books, { liveBins, binsVersion: b.version, now, feeFnOf: () => fn, feeInfoOf: () => info }, cfg)) {
      if (validateSignal(s).ok) signals.push(s); else invalid++;
    }
  }
  const by = (f) => signals.reduce((o, s) => { const k = f(s); o[k] = (o[k] ?? 0) + 1; return o; }, {});
  const evs = signals.map((s) => s.evPerShare).sort((x, y) => x - y);
  const contra = signals.filter((s) => (s.side === 'YES' && s.bin.direction === 'under') || (s.side === 'NO' && s.bin.direction === 'over'));
  console.log(JSON.stringify({
    events: events.length, singleMarketEvents: events.filter((e) => e.markets.length === 1).length, walkMs,
    considered: r.considered, candidates: r.candidates.length, dropped: r.dropped,
    bookTokens: tokens.length, booksReturned: books.size, booksMs,
    signals: signals.length, invalid, tradable: signals.filter((s) => s.tradable).length,
    belowMinOrder: signals.filter((s) => s.reason === 'below_min_order').length,
    byCategory: by((s) => s.category), bySide: by((s) => s.side), byHorizon: by((s) => s.horizon),
    evPerShare: { p10: q(evs, 0.1), p50: q(evs, 0.5), p90: q(evs, 0.9), max: evs.at(-1) ?? null },
    oppositeToBinDirection: contra.length, liveBins: Object.keys(liveBins).length, byBin: by((s) => s.binKey),
  }, null, 2));
  for (const s of signals.sort((x, y) => y.evPerShare - x.evPerShare).slice(0, 15)) {
    console.log(`  ${s.side.padEnd(3)} ask ${s.ask.toFixed(3)} · ${s.binKey} rate ${s.bin.rate.toFixed(3)} [${s.bin.lo.toFixed(3)}, ${s.bin.hi.toFixed(3)}] ${s.bin.direction} · EV ${(s.evPerShare * 100).toFixed(1)}¢ · ${s.shares} sh · ${String(s.question).slice(0, 60)}`);
  }
  return 0;
}

main().then((c) => process.exit(c)).catch((e) => { console.error('[cal-candidates-dry] FAILED', e?.message ?? e); process.exit(1); });
