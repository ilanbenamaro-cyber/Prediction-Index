// scripts/dry/resolution-risk-dry.mjs — READ-ONLY impact of PR 6.4 (UMA resolution flags) on the live screener.
// Live gamma walk (the universe cron's own endpoint, with the 6.4 poller keys) -> every tradable market's flag
// (core/edges/resolution.js); then the CURRENT edges and signals of the target project (read-only client, JSON-path
// selects only, never booksUsed) are matched by market id:
//   edges   with a proposed / disputed leg (chip), tradable edges a disputed leg would make untradable (flip), and the
//           untradable ones whose reason would become resolution_disputed;
//   signals on a proposed market (chip) and on a disputed market (no signal: would close, reason resolution_disputed).
// Also counts the structured legs the universe would carry a flag on.
// Usage: node scripts/dry/resolution-risk-dry.mjs [--prod]   (exit 0; 2 = not run). Design: notes/2026-12-resolution-risk-active.md
import { operatorClients } from '../operator-env.mjs';
import { createPoller } from '../../lib/ingest/poller.mjs';
import { readAllPages } from '../../lib/db/postgrest.mjs';
import { classifyEventStructure } from '../../core/edges/structure.js';
import { resolutionOf, worstResolution } from '../../core/edges/resolution.js';
import { REASON_ORDER } from '../../core/edges/detect.js';

const c = operatorClients(process.argv.slice(2), { label: 'resolution-risk-dry' });
console.log(c.banner);

const t0 = Date.now();
const events = await createPoller({ userAgent: 'prediction-index/1.0 (resolution-risk dry scan, read-only)' }).listUniverse();
const flag = new Map();
let markets = 0;
for (const ev of events)
  for (const m of ev.markets ?? []) {
    markets++;
    const f = resolutionOf(m);
    if (f) flag.set(String(m.id), f);
  }
const structures = events.map(classifyEventStructure).filter(Boolean);
const legFlags = { proposed: 0, disputed: 0 };
let structLegs = 0;
for (const s of structures)
  for (const l of s.legs) {
    structLegs++;
    if (l.resolution) legFlags[l.resolution]++;
  }
const tally = (vals) => vals.reduce((o, v) => ({ ...o, [v]: (o[v] ?? 0) + 1 }), {});
console.log(
  `gamma: ${events.length} open events, ${markets} tradable markets, flagged ${JSON.stringify(tally([...flag.values()]))} (${Math.round((Date.now() - t0) / 1000)} s)`,
);
console.log(`universe: ${structures.length} structures, ${structLegs} legs, flagged legs ${JSON.stringify(legFlags)}`);

const page = (table, cols) => readAllPages((from, to) => c.sr.from(table).select(cols).order('id').range(from, to));
const edges = await page('edges_current', 'id, tradable:edge->tradable, reason:edge->reason, legs:edge->legs');
let signals = [];
try {
  signals = await page('calibration_current', 'id, marketId:signal->marketId, tradable:signal->tradable');
} catch (e) {
  console.log(`calibration_current not read: ${e.message}`);
}

const rank = (r) => (r == null ? REASON_ORDER.length : REASON_ORDER.indexOf(r));
const out = { edges: edges.length, proposed: 0, disputed: 0, flips: 0, reasonChanges: 0, samples: [] };
for (const e of edges) {
  const worst = worstResolution((e.legs ?? []).map((l) => flag.get(String(l.marketId)) ?? null));
  if (!worst) continue;
  out[worst]++;
  if (worst !== 'disputed') continue;
  if (e.tradable === true) out.flips++;
  else if (rank('resolution_disputed') < rank(e.reason)) out.reasonChanges++;
  if (out.samples.length < 5) out.samples.push(`${e.id} (${e.tradable ? 'tradable' : `untradable ${e.reason}`})`);
}
const sig = { signals: signals.length, proposed: 0, disputed: 0, tradableDisputed: 0, samples: [] };
for (const s of signals) {
  const f = flag.get(String(s.marketId));
  if (f) sig[f]++;
  if (f === 'disputed' && s.tradable === true) sig.tradableDisputed++;
  if (f && sig.samples.length < 5) sig.samples.push(`${f}: signal ${s.id} market ${s.marketId}${s.tradable ? ' (tradable)' : ''}`);
}
console.log(
  `edges_current: ${out.edges} edges; a proposed leg (chip only): ${out.proposed}; a disputed leg: ${out.disputed} ` +
    `(tradable -> untradable: ${out.flips}; reason -> resolution_disputed on untradable rows: ${out.reasonChanges})`,
);
for (const s of out.samples) console.log(`  disputed: edge ${s}`);
console.log(
  `calibration_current: ${sig.signals} signals; on a proposed market (chip): ${sig.proposed}; on a disputed market (would close): ${sig.disputed} (${sig.tradableDisputed} tradable)`,
);
for (const s of sig.samples) console.log(`  ${s}`);
