// scripts/dry/stored-shape-changes.mjs — READ-ONLY list of STORED markets whose compute route (or generic ladder
// thresholds) changes under the 1.17.0 survival router. Selects `markets` rows only (no records, small egress) and
// GETs each one's gamma event; never writes. Stored RESOLVED rows are never recomputed by a cron (gotcha 6), so they
// keep their old record until an operator remediates (O8): this script only lists them.
//   node scripts/dry/stored-shape-changes.mjs [--prod] [--json out.json]     (run from the repo root: .env.prod)
// A route change: no D37 proof, every leg $-worded, not touch/bucket (the pre-1.17.0 'survival' route), and the new
// text route is not 'survival'. A threshold change: a generic (unpinned) survival ladder whose legacy mantissa parse
// ('$1B' → 1) differs from the absolute-dollar parse in the ladder's unit.
import { writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { resolveTarget } from '../operator-env.mjs';
import { readOnlyGuard } from '../verify-edges-schema.mjs';
import { marketShapeFromEvent, survivalUnitFromMarkets, parseClobTokenIds } from '../../core/fetch.js';
import { parseMoney } from '../../core/money.js';
import { PINNED_CONFIGS } from '../../core/markets/manifest.mjs';

const UA = 'prediction-index/1.0 (stored shape scan, read-only)';
const argv = process.argv.slice(2);
const jsonAt = argv.indexOf('--json');
const out = jsonAt >= 0 ? argv[jsonAt + 1] : null;
if (jsonAt >= 0 && (!out || out.startsWith('--'))) { console.error('--json needs a path'); process.exit(2); }
const { url, serviceKey, banner } = resolveTarget(argv.filter((a, i) => a !== '--json' && i !== jsonAt + 1));
console.log(`[stored-shape-changes] ${banner}`);
console.log('[stored-shape-changes] read-only: select on public.markets only (readOnlyGuard on), gamma GET only');
const sr = readOnlyGuard(createClient(url, serviceKey, { auth: { persistSession: false } }), true);

const rows = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await sr.from('markets').select('id, kind, resolution_status').order('id').range(from, from + 999);
  if (error) { console.error(`[stored-shape-changes] FAIL: markets select: ${error.message}`); process.exit(1); }
  rows.push(...data);
  if (data.length < 1000) break;
}
const pinned = new Set(PINNED_CONFIGS.map((c) => c.event_slug));
const DOLLAR = /\$(\d+\.?\d*)/;
const TOUCH = /\((?:LOW|HIGH)\)/;
const legacyMantissa = (q) => { const m = String(q).match(DOLLAR); return m ? parseFloat(m[1]) : null; };

const routeChanges = [], thresholdChanges = [], failures = [];
let next = 0;
const candidates = rows.filter((r) => r.kind === 'threshold_ladder' || r.kind === 'categorical' || r.kind == null);
async function worker() {
  while (next < candidates.length) {
    const r = candidates[next++];
    let ev;
    try {
      const res = await fetch(`https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(r.id)}`, { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Encoding': 'gzip' } });
      if (!res.ok) throw new Error(`gamma ${res.status}`);
      const arr = await res.json();
      ev = Array.isArray(arr) ? arr[0] : null;
      if (!ev) throw new Error('no event');
    } catch (e) { failures.push({ id: r.id, error: e.message }); continue; }
    const qs = (ev.markets ?? []).map((m) => m.question ?? '');
    if (qs.length < 2) continue;
    let shape;
    const warn = console.warn, err = console.error;
    console.warn = () => {}; console.error = () => {};
    try { shape = marketShapeFromEvent(ev, null, Date.now()).shape; } finally { console.warn = warn; console.error = err; }
    const allDollar = qs.every((q) => DOLLAR.test(q));
    const legacySurvival = shape !== 'deadline_cdf' && shape !== 'directional_touch' && shape !== 'bucket_pmf'
      && allDollar && !qs.some((q) => TOUCH.test(q));
    const row = { id: r.id, stored_kind: r.kind, resolution_status: r.resolution_status, legs: qs.length };
    if (legacySurvival && shape !== 'survival') routeChanges.push({ ...row, from: 'survival', to: shape });
    if (shape === 'survival' && !pinned.has(r.id)) {
      const unit = survivalUnitFromMarkets(ev.markets);
      const legs = ev.markets.filter((m) => parseClobTokenIds(m));
      const oldT = legs.map((m) => legacyMantissa(m.question));
      const newT = legs.map((m) => Number((parseMoney(m.question).value / unit.divisor).toPrecision(12)));
      if (oldT.some((t, i) => t !== newT[i])) thresholdChanges.push({ ...row, unit: unit.unit, old: [...oldT].sort((a, b) => a - b), new: [...newT].sort((a, b) => a - b) });
    }
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
const byStatus = (list) => list.reduce((a, x) => ((a[x.resolution_status] = (a[x.resolution_status] ?? 0) + 1), a), {});
const report = {
  at: new Date().toISOString(), target: banner, storedMarkets: rows.length, checked: candidates.length,
  routeChanges: { count: routeChanges.length, byStatus: byStatus(routeChanges), rows: routeChanges },
  thresholdChanges: { count: thresholdChanges.length, byStatus: byStatus(thresholdChanges), rows: thresholdChanges },
  gammaFailures: failures,
};
if (out) writeFileSync(out, JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
