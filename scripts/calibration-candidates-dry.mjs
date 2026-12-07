// scripts/calibration-candidates-dry.mjs — READ-ONLY dry candidate pass (design §7, plan Task 9 step 7).
//
//   node scripts/calibration-candidates-dry.mjs --bins-file .calibration-dry/<name>.jsonl   # bins from a dry run (no DB)
//   node scripts/calibration-candidates-dry.mjs [--prod]                                    # bins = latest stored version
//
// Walks the live universe, picks candidates from gamma quotes, fetches their real books and runs the signal
// detector exactly as the minute scan would. Writes nothing anywhere. Prints how many rows the list would show,
// the extra book tokens and fetch time (against the scan's headroom), and how many signals sit on the side
// OPPOSITE their bin's measured direction (owner open question 1).
// Exit (D19): 0 ran · 1 failure · 2 not run (no bins).

import { createClient } from '@supabase/supabase-js';
import { readFileSync, existsSync } from 'node:fs';
import { createPoller } from '../lib/ingest/poller.mjs';
import { feeFnFromSchedule } from '../lib/ingest/fees.mjs';
import * as store from '../lib/calibration-store.mjs';
import { aggregateSamples, buildBins, liveBinsOf } from '../core/calibration/bins.js';
import { findCandidates } from '../core/calibration/candidates.js';
import { detectCalibration } from '../core/calibration/signal.js';
import { validateSignal } from '../core/calibration/validate.js';
import { resolveTarget } from './operator-env.mjs';

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const binsFile = opt('--bins-file');

async function loadBins() {
  if (binsFile) {
    if (!existsSync(binsFile)) return null;
    const samples = readFileSync(binsFile, 'utf8').split('\n').filter(Boolean).flatMap((l) => JSON.parse(l).samples);
    const { version, bins } = buildBins(aggregateSamples(samples));
    return { version: `dry-${version}`, bins };
  }
  const { url, serviceKey, banner } = resolveTarget(argv.includes('--prod') ? ['--prod'] : []);
  console.log(`[cal-candidates-dry] ${banner} (read-only)`);
  const c = createClient(url, serviceKey, { auth: { persistSession: false } });
  const b = await store.readLatestBins(c);
  return b && { version: b.version, bins: [...b.bins.values()] };
}

const q = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] : null);

async function main() {
  const b = await loadBins();
  if (!b) { console.error('[cal-candidates-dry] NOT RUN: no bins (run the backfill dry run first, or pass --bins-file)'); return 2; }
  const liveBins = liveBinsOf(b.bins);
  console.log(`[cal-candidates-dry] bins ${b.version}: ${Object.keys(liveBins).length} live`);
  const ingest = createPoller({ userAgent: 'prediction-index/1.0 (calibration-dry)' });
  let t = Date.now();
  const events = await ingest.listUniverse();
  const walkMs = Date.now() - t;
  const feeOf = new Map();
  for (const ev of events) for (const m of ev.markets) feeOf.set(String(m.id), { feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule });
  const now = Date.now();
  const r = findCandidates(events, liveBins, {
    now, feeFnOfMarket: (m) => feeFnFromSchedule({ feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule }), feeIndexOf: () => 0,
  });
  const tokens = [...new Set(r.candidates.flatMap((c) => [String(c.yesToken), String(c.noToken)]))];
  t = Date.now();
  const books = await ingest.getBooks(tokens);
  const booksMs = Date.now() - t;
  const signals = [];
  let invalid = 0;
  for (const c of r.candidates) {
    const info = feeOf.get(c.marketId);
    const fn = feeFnFromSchedule(info);
    for (const s of detectCalibration(c, books, { liveBins, binsVersion: b.version, now, feeFnOf: () => fn, feeInfoOf: () => info })) {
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
    oppositeToBinDirection: contra.length,
  }, null, 2));
  for (const s of signals.sort((x, y) => y.evPerShare - x.evPerShare).slice(0, 15)) {
    console.log(`  ${s.side.padEnd(3)} ask ${s.ask.toFixed(3)} · ${s.binKey} rate ${s.bin.rate.toFixed(3)} [${s.bin.lo.toFixed(3)}, ${s.bin.hi.toFixed(3)}] ${s.bin.direction} · EV ${(s.evPerShare * 100).toFixed(1)}¢ · ${s.shares} sh · ${String(s.question).slice(0, 60)}`);
  }
  return 0;
}

main().then((c) => process.exit(c)).catch((e) => { console.error('[cal-candidates-dry] FAILED', e?.message ?? e); process.exit(1); });
