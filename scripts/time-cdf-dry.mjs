// scripts/time-cdf-dry.mjs — READ-ONLY live dry run of the deadline_cdf router (no env, no DB, no writes).
// Walks the live universe (slim feed, used ONLY to enumerate candidates), pre-filters to boards whose route could
// plausibly change, fetches each candidate's FULL gamma event (closed legs included — ruling R6), and compares
// marketShapeFromEvent (new router) with marketShapeFromMarkets (today's router) on the same full event.
// Usage: node scripts/time-cdf-dry.mjs [--samples N] [--concurrency N<=5] [--limit N] [--json out.json]
// Pass: every shape change is old in {categorical,survival,unsupported,directional_touch} -> deadline_cdf, and the
// board is in the proof set. Exit code 1 when a violation is found.
import { writeFileSync } from 'node:fs';
import { createPoller } from '../lib/ingest/poller.mjs';
import { classifyEventStructure } from '../core/edges/structure.js';
import { fetchEvent, marketShapeFromEvent, marketShapeFromMarkets, deadlineCdfMetaFromEvent, fetchDeadlineCdfSnapshot } from '../core/fetch.js';
import { proveLadder } from '../core/timing/proof.js';
import { buildDeadlineCdfRecord } from '../core/deadline-cdf.js';
import { HOSTED_VERCEL } from '../lib/freshness-schedule.mjs';
import { classifyLifecycle } from '../core/lifecycle.js';
import METHODOLOGY from '../core/methodology.json' with { type: 'json' };

const UA = 'prediction-index/1.0 (time-cdf dry run, read-only)';
const die = (msg) => { console.error(`time-cdf-dry: ${msg}`); process.exit(1); };
const KNOWN = ['--samples', '--concurrency', '--limit', '--json'];
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) die(`unexpected argument ${a}`);
  if (!KNOWN.includes(a)) die(`unknown flag ${a}`);
  const v = process.argv[i + 1];
  if (v == null || v.startsWith('--')) die(`${a} needs a value`);
  i++;
}
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const intArg = (k, d) => { const v = arg(k); if (v == null) return d; const n = Number(v); if (!Number.isInteger(n) || n < 1) die(`${k} must be a positive integer`); return n; };
const samples = intArg('--samples', 10);
const concurrency = Math.min(intArg('--concurrency', 4), 5);
const limit = intArg('--limit', Infinity);

// core/fetch.js has no User-Agent of its own: add ours to every outgoing request of this script.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init = {}) => realFetch(url, { ...init, headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers ?? {}) } });

const t0 = Date.now();
const poller = createPoller({ userAgent: UA });
const universe = await poller.listUniverse(); // slim feed: >= 2 open legs events + single-leg calibration rows
const multi = universe.filter((e) => Array.isArray(e.markets) && e.markets.length >= 2);

const BY_BEFORE = /\b(by|before)\b/i;
const OLD_CHANGEABLE = new Set(['categorical', 'survival', 'unsupported', 'directional_touch']);
const skipped = { single_open_leg: universe.length - multi.length, no_deadline_signal: 0, slim_shape_binary_or_bucket: 0 };
const candidates = [];
for (const e of multi) {
  const family = classifyEventStructure(e)?.family;
  let slimShape = null;
  try { slimShape = marketShapeFromMarkets(e.markets); } catch { /* handled below */ }
  const byBefore = e.markets.some((m) => BY_BEFORE.test(m.question ?? ''));
  if (family === 'deadline') { candidates.push(e); continue; }
  if (slimShape && OLD_CHANGEABLE.has(slimShape) && byBefore) { candidates.push(e); continue; }
  if (slimShape && !OLD_CHANGEABLE.has(slimShape)) skipped.slim_shape_binary_or_bucket++; else skipped.no_deadline_signal++;
}
const work = candidates.slice(0, limit);
const slugOf = (e) => e.slug ?? null;
const noSlug = work.filter((e) => !slugOf(e));
if (noSlug.length) die(`${noSlug.length} candidate events have no slug in the slim feed`);

const NOW = Date.now();
const rows = []; const fetchFailures = []; const codeErrors = [];
let next = 0;
async function worker() {
  while (next < work.length) {
    const e = work[next++];
    let full;
    try { full = await fetchEvent(slugOf(e)); } catch (err) {
      fetchFailures.push({ slug: slugOf(e), error: String(err?.message ?? err) });
      continue;
    }
    try {
      const oldShape = marketShapeFromMarkets(full.markets);
      const proof = proveLadder(full, NOW);
      const { shape: newShape } = marketShapeFromEvent(full, null, NOW);
      rows.push({ slug: slugOf(e), title: full.title ?? e.title ?? slugOf(e), legsFull: full.markets.length, oldShape, newShape, proof, full });
    } catch (err) {
      // not a network problem: a throw here is a code bug in the proof / router
      codeErrors.push({ slug: slugOf(e), error: String(err?.message ?? err) });
    }
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency, work.length) }, worker));
if (codeErrors.length) { console.error(JSON.stringify({ codeErrors }, null, 1)); die(`${codeErrors.length} boards threw in proveLadder/marketShapeFromEvent (code bug, not a fetch failure)`); }
if (fetchFailures.length) { console.error(JSON.stringify({ fetchFailures }, null, 1)); die(`${fetchFailures.length} full-event fetches failed (a partial walk is not reported as complete)`); }

const proven = rows.filter((r) => r.proof);
const changed = rows.filter((r) => r.oldShape !== r.newShape);
const violations = [];
for (const r of changed) {
  if (!(OLD_CHANGEABLE.has(r.oldShape) && r.newShape === 'deadline_cdf')) violations.push({ slug: r.slug, title: r.title, why: `${r.oldShape} -> ${r.newShape} is not an allowed change` });
  else if (!r.proof) violations.push({ slug: r.slug, title: r.title, why: 'routed to deadline_cdf without being in the proof set' });
}
for (const r of rows) if (r.newShape === 'deadline_cdf' && !r.proof) violations.push({ slug: r.slug, title: r.title, why: 'deadline_cdf without a proof' });
for (const r of rows) if (r.proof && r.newShape !== 'deadline_cdf') violations.push({ slug: r.slug, title: r.title, why: 'proof set member not routed to deadline_cdf' });

const pairCount = (r) => r.proof.curve_legs.length;
const byOld = {};
for (const r of changed) byOld[r.oldShape] = (byOld[r.oldShape] ?? 0) + 1;
const curveLegs = proven.reduce((t, r) => t + r.proof.curve_legs.length, 0);
const notComparable = proven.reduce((t, r) => t + r.proof.not_comparable.length, 0);

// sample records through the compute path: meta from the full event -> priced snapshot -> builder (no validate/DB)
const statusOf = (legs) => legs.map((l, i) => ({ threshold: i, closed: l.closed, active: l.active, accepting_orders: l.accepting_orders,
  umaResolutionStatus: l.uma_resolution_status, outcomes: l.outcomes, outcomePrices: l.outcome_prices }));
const sampleRows = [...proven].sort((a, b) => pairCount(b) - pairCount(a)).filter((_, i, arr) => i % Math.max(1, Math.floor(arr.length / samples)) === 0).slice(0, samples);
const sampleOut = []; const sampleFailures = [];
for (const r of sampleRows) {
  try {
    const meta = deadlineCdfMetaFromEvent(r.full, r.proof);
    const lifecycle = classifyLifecycle(statusOf(meta.all_legs), new Date().toISOString());
    const live = await fetchDeadlineCdfSnapshot(meta, r.slug);
    const config = { id: r.slug, event_slug: r.slug, name: live.title || r.slug, kind: 'deadline_cdf', platform: 'prediction index',
      market_url: `https://polymarket.com/event/${r.slug}`, resolves: live.end_date ? live.end_date.slice(0, 10) : null };
    const d = buildDeadlineCdfRecord(live, METHODOLOGY.version, config, lifecycle, r.proof, undefined, HOSTED_VERCEL).snapshot.derived;
    sampleOut.push({ title: r.title, slug: r.slug, lifecycle: lifecycle.state, oldShape: r.oldShape,
      curve: d.legs.map((l) => `${l.deadline.slice(0, 10)} raw ${l.raw_probability?.toFixed(3) ?? 'none'} adj ${l.adjusted_probability?.toFixed(3) ?? '-'}`),
      windows: d.windows ?? null, median: d.median ?? null, order_breaks: d.order_breaks ?? [], not_comparable: d.not_comparable ?? [], narrative: d.narrative });
  } catch (err) { sampleFailures.push({ slug: r.slug, error: String(err?.message ?? err) }); }
}

const report = {
  at: new Date(NOW).toISOString(), runMs: Date.now() - t0,
  universe: { slimEvents: universe.length, withAtLeast2OpenLegs: multi.length,
    prefilteredCandidates: candidates.length, fullEventsFetched: rows.length, skipped,
    scope: 'counts below cover the pre-filtered candidate set only (full events, closed legs included); skipped events are assumed unchanged and unproven' },
  provenBoards: proven.length, provenVs242: `${((proven.length / 242 - 1) * 100).toFixed(1)}% vs 242 (2026-12-17 slim-feed edge-classifier count)`,
  curveLegs, notComparableLegs: notComparable, allProvenBoardLegs: curveLegs + notComparable,
  shapeChanges: { total: changed.length, byOldShape: byOld,
    list: changed.map((r) => `${r.slug}: ${r.oldShape} -> ${r.newShape} (curve ${r.proof?.curve_legs.length ?? 0}/${r.proof ? r.proof.curve_legs.length + r.proof.not_comparable.length : 0} legs)`) },
  provenButOldShapeUnchanged: proven.filter((r) => r.oldShape === r.newShape).length,
  violations, sampleFailures, samples: sampleOut,
};
const out = arg('--json');
if (out) writeFileSync(out, JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
for (const v of violations) console.error(`FAIL violation ${v.slug}: ${v.why}`);
for (const f of sampleFailures) console.error(`FAIL sample ${f.slug}: ${f.error}`);
if (violations.length || sampleFailures.length) process.exit(1);
