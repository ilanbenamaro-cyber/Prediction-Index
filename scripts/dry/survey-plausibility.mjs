// scripts/dry/survey-plausibility.mjs — READ-ONLY survey for the plausibility monitor.
//
// Measures, per candidate signature, how often it fires on real stored data, so the
// monitor's thresholds are grounded in distributions rather than guesses. It issues
// SELECTs only: no insert/update/delete/rpc anywhere in this file.
//
//   node scripts/dry/survey-plausibility.mjs           # dev  (.env.local)
//   node scripts/dry/survey-plausibility.mjs --prod    # prod (.env.prod)
//   add --json to print the full machine-readable result instead of the summary.
//
// Exit: 0 = survey ran (findings are data, not failures) · 1 = query error · 2 = env missing.

import { createClient } from '@supabase/supabase-js';
import { createReadOnlyClient } from '../../lib/read-only-client.mjs';
import { readFileSync, existsSync } from 'node:fs';

const PROD = process.argv.includes('--prod');
const JSON_OUT = process.argv.includes('--json');

function parseEnv(file) {
  if (!existsSync(file)) { console.error(`missing ${file} (run from repo root)`); process.exit(2); }
  return Object.fromEntries(readFileSync(file, 'utf8').split('\n')
    .map((l) => l.trim().replace(/^export\s+/, ''))
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^['"]|['"]$/g, '')]; }));
}
const env = parseEnv(PROD ? '.env.prod' : '.env.local');
const url = PROD ? env.PROD_SUPABASE_URL : env.SUPABASE_URL;
const key = PROD ? env.PROD_SUPABASE_SERVICE_ROLE_KEY : env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error('Supabase URL/service key missing for target'); process.exit(2); }
const REF = new URL(url).hostname.split('.')[0];
const sb = createReadOnlyClient(createClient, url, key, { auth: { persistSession: false } }, { label: 'survey-plausibility' });
const NOW = Date.now();
const H = 3600e3;

async function all(table, cols, order = 'id') {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select(cols).order(order).range(from, from + 999);
    if (error) { console.error(`[survey] ${table}: ${error.message}`); process.exit(1); }
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

// ---- stats helpers ----
const q = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const dist = (xs) => xs.length ? { n: xs.length, min: q(xs, 0), p50: q(xs, 0.5), p90: q(xs, 0.9), p99: q(xs, 0.99), max: q(xs, 1) } : { n: 0 };
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

const R = { target: `${PROD ? 'PROD' : 'DEV'} ${REF}`, at: new Date(NOW).toISOString(), signatures: {} };
const sig = (id, title, body) => { R.signatures[id] = { title, ...body }; };

// ---- load ----
const markets = await all('markets', 'id,kind,resolution_status,backfill_status,backfilled_through,created_at,last_checked_at,config', 'id');
const latest = await all('market_latest', 'market_id,fetched_at,cached_at,lifecycle_state,methodology_version,schema_version,stale_after,record', 'market_id');
const history = await all('market_history', 'id,market_id,snapshot_date,snapshot_hour,kind,source,probability,dominant_prob,dominant_outcome,implied_median,created_at');
const cron = await all('cron_runs', 'id,started_at,completed_at,run_date,snapshot_hour,status,total,success,failed,skipped_resolved,skipped_already,failures,backfill_retried');
const ow = await all('org_watchlist', 'market_id,created_at', 'market_id');
const pw = await all('personal_watchlist', 'market_id,created_at', 'market_id');

const mById = Object.fromEntries(markets.map((m) => [m.id, m]));
const watchedSince = {};
for (const w of [...ow, ...pw]) {
  const t = Date.parse(w.created_at);
  if (!(w.market_id in watchedSince) || t < watchedSince[w.market_id]) watchedSince[w.market_id] = t;
}
const watched = new Set(Object.keys(watchedSince));
R.population = {
  markets: markets.length, watched: watched.size, latest_rows: latest.length,
  history_rows: history.length, cron_runs: cron.length,
  by_kind: markets.reduce((a, m) => ((a[m.kind] = (a[m.kind] || 0) + 1), a), {}),
};

// =====================================================================
// A. VALUE PLAUSIBILITY (latest stored record per market)
// =====================================================================
const a1 = [], a2 = [], spreads = [], a3sums = [], a3hits = [], a4 = [], a5 = [], a6 = [], a7 = [];
for (const r of latest) {
  const s = r.record?.snapshot; if (!s) continue;
  const m = mById[r.market_id]; const kind = m?.kind; const w = watched.has(r.market_id);
  const legs = Array.isArray(s.raw_inputs) ? s.raw_inputs : [];
  for (const L of legs) {
    const mid = num(L.midpoint), bid = num(L.best_bid), ask = num(L.best_ask);
    const src = L.midpoint_source;
    // A1: exact-0.5 legs from a CLOB scalar (the fabrication value) — post-1.12 should be ~0
    if (mid === 0.5 && (src === 'clob_midpoint' || src === 'last_trade')) a1.push({ id: r.market_id, w, src, bid, ask, mv: r.methodology_version });
    // A2: a midpoint-sourced leg without a two-sided book (witness violation, D5)
    if (src === 'clob_midpoint') {
      const twoSided = finite(bid) && finite(ask) && bid > 0 && ask < 1 && ask >= bid;
      if (!twoSided) a2.push({ id: r.market_id, w, bid, ask, mid, mv: r.methodology_version });
      else spreads.push({ spread: ask - bid, id: r.market_id, w, lifecycle: r.lifecycle_state });
    }
  }
  const d = s.derived || {};
  // A3: categorical raw-sum vs de-vig. De-vigged = probability !== raw_probability on some outcome.
  if (kind === 'categorical' && Array.isArray(d.outcomes) && d.outcomes.length) {
    const rawSum = d.outcomes.reduce((t, o) => t + (num(o.raw_probability) ?? 0), 0);
    const devig = d.outcomes.some((o) => finite(o.probability) && finite(o.raw_probability) && Math.abs(o.probability - o.raw_probability) > 1e-9);
    if (r.lifecycle_state === 'OPEN') a3sums.push({ rawSum, devig, id: r.market_id, w });
    if (devig && (rawSum < 0.8 || rawSum > 1.2)) a3hits.push({ id: r.market_id, w, rawSum: +rawSum.toFixed(4) });
  }
  // A4: any served probability outside [0,1] or non-finite where present
  const probs = [];
  if ('probability' in d) probs.push(['probability', d.probability]);
  if ('probability_no' in d) probs.push(['probability_no', d.probability_no]);
  if ('dominant_prob' in d) probs.push(['dominant_prob', d.dominant_prob]);
  for (const o of d.outcomes || []) probs.push(['outcome', o.probability]);
  for (const k of d.markets || []) probs.push(['ladder', k.adjusted_prob]);
  // undefined = key omitted by design (D15: raw-display / deadline boards omit `probability`)
  for (const [f, v] of probs) if (v !== null && v !== undefined && (!finite(v) || v < -1e-9 || v > 1 + 1e-9)) a4.push({ id: r.market_id, f, v });
  // A5: binary p + p_no ≠ 1
  if (kind === 'binary' && finite(d.probability) && finite(d.probability_no) && Math.abs(d.probability + d.probability_no - 1) > 1e-6) a5.push({ id: r.market_id, sum: d.probability + d.probability_no });
  // A6: ladder raw non-monotonicity size (survival legs should be non-increasing in threshold)
  if (kind === 'threshold_ladder' && Array.isArray(d.markets)) {
    const v = d.adjustment?.max_adjustment; if (finite(v)) a6.push({ v, id: r.market_id, w, viol: d.adjustment?.monotonicity_violations });
  }
  // A7: methodology version of the stored latest vs current (watched OPEN should be current)
  a7.push({ id: r.market_id, w, mv: r.methodology_version, lc: r.lifecycle_state });
}
const currentMv = JSON.parse(readFileSync('core/methodology.json', 'utf8')).version ?? JSON.parse(readFileSync('core/methodology.json', 'utf8')).methodology_version;
sig('A1', 'exact-0.5 leg from a CLOB scalar (fabrication value)', { count: a1.length, watched: a1.filter((x) => x.w).length, by_version: tally(a1, (x) => x.mv), sample: a1.slice(0, 8) });
sig('A2', 'midpoint-sourced leg without a two-sided book (witness violation)', { count: a2.length, watched: a2.filter((x) => x.w).length, by_version: tally(a2, (x) => x.mv), sample: a2.slice(0, 8) });
sig('A2b', 'bid-ask spread on midpoint-sourced OPEN legs (how wide a "live" book gets)', {
  all: dist(spreads.filter((x) => x.lifecycle === 'OPEN').map((x) => x.spread)),
  watched: dist(spreads.filter((x) => x.w && x.lifecycle === 'OPEN').map((x) => x.spread)),
  over_0_25: spreads.filter((x) => x.lifecycle === 'OPEN' && x.spread > 0.25).length,
  over_0_50: spreads.filter((x) => x.lifecycle === 'OPEN' && x.spread > 0.5).length,
});
sig('A3', 'categorical raw-sum on OPEN boards; de-vig applied with sum outside [0.8,1.2]', {
  devig_sum: dist(a3sums.filter((x) => x.devig).map((x) => x.rawSum)),
  raw_display_sum: dist(a3sums.filter((x) => !x.devig).map((x) => x.rawSum)),
  hits: a3hits,
});
sig('A4', 'served probability non-finite or outside [0,1]', { count: a4.length, sample: a4.slice(0, 8) });
sig('A5', 'binary probability + probability_no ≠ 1', { count: a5.length, sample: a5.slice(0, 8) });
sig('A6', 'ladder isotonic max_adjustment (size of raw non-monotonicity)', { dist: dist(a6.map((x) => x.v)), top: [...a6].sort((a, b) => b.v - a.v).slice(0, 5) });
sig('A7', 'latest-record methodology version (current = ' + currentMv + ')', {
  watched_open: tally(a7.filter((x) => x.w && x.lc === 'OPEN'), (x) => x.mv),
  browse_open: tally(a7.filter((x) => !x.w && x.lc === 'OPEN'), (x) => x.mv),
});

// =====================================================================
// B. FRESHNESS / LIFECYCLE
// =====================================================================
const latestBy = Object.fromEntries(latest.map((r) => [r.market_id, r]));
const histBy = {};
for (const h of history) (histBy[h.market_id] ||= []).push(h);
for (const k in histBy) histBy[k].sort((a, b) => (a.snapshot_date + String(a.snapshot_hour).padStart(2, '0')).localeCompare(b.snapshot_date + String(b.snapshot_hour).padStart(2, '0')));
const slotMs = (h) => Date.parse(h.snapshot_date + 'T00:00:00Z') + h.snapshot_hour * H;

// B1 (S5 cron-clock): watched, not RESOLVED → hours since the newest cron history row, gated by watched-since
const b1 = [];
for (const id of watched) {
  const m = mById[id]; const lr = latestBy[id];
  if (!m || m.resolution_status === 'resolved' || lr?.lifecycle_state === 'RESOLVED') continue;
  const rows = (histBy[id] || []).filter((h) => h.source === 'cron');
  const newest = rows.length ? slotMs(rows[rows.length - 1]) : null;
  const ageH = newest ? (NOW - newest) / H : null;
  const watchedH = (NOW - watchedSince[id]) / H;
  b1.push({ id, ageH: ageH && +ageH.toFixed(1), watchedH: +watchedH.toFixed(1), lifecycle: lr?.lifecycle_state, status: m.resolution_status });
}
sig('B1', 'S5 cron-clock: watched non-resolved market, hours since newest cron history row', { rows: b1, dist: dist(b1.filter((x) => x.ageH !== null).map((x) => x.ageH)) });

// B2 (S8 stuck transition): markets.resolution_status disagrees with market_latest.lifecycle_state
const map = { open: 'OPEN', closed_pending: 'CLOSED_PENDING', resolved: 'RESOLVED' };
const b2 = [];
for (const m of markets) {
  const lr = latestBy[m.id];
  if (!lr) { b2.push({ id: m.id, w: watched.has(m.id), markets: m.resolution_status, latest: null, note: 'no snapshot' }); continue; }
  if (map[m.resolution_status] !== lr.lifecycle_state) b2.push({ id: m.id, w: watched.has(m.id), markets: m.resolution_status, latest: lr.lifecycle_state, fetched_at: lr.fetched_at });
}
sig('B2', 'S8 stuck transition: markets.resolution_status ≠ market_latest.lifecycle_state (same-DB join)', { count: b2.length, watched: b2.filter((x) => x.w).length, rows: b2 });

// B3: latest OPEN record whose stated end ("resolves") is in the past, by age of the record
const b3 = [];
for (const r of latest) {
  if (r.lifecycle_state !== 'OPEN') continue;
  const res = mById[r.market_id]?.config?.resolves ?? r.record?.asset?.resolves;
  const t = res ? Date.parse(res) : NaN;
  const pastEndDays = Number.isFinite(t) ? (NOW - t) / (24 * H) : null;
  const ageDays = (NOW - Date.parse(r.fetched_at)) / (24 * H);
  b3.push({ id: r.market_id, w: watched.has(r.market_id), pastEndDays: pastEndDays && +pastEndDays.toFixed(1), ageDays: +ageDays.toFixed(1) });
}
sig('B3', 'OPEN latest records: days past stated end date, and record age', {
  open_total: b3.length,
  with_end_date: b3.filter((x) => x.pastEndDays !== null).length,
  past_end: b3.filter((x) => x.pastEndDays > 0).length,
  past_end_watched: b3.filter((x) => x.pastEndDays > 0 && x.w),
  age_days_browse: dist(b3.filter((x) => !x.w).map((x) => x.ageDays)),
  age_days_watched: dist(b3.filter((x) => x.w).map((x) => x.ageDays)),
});

// =====================================================================
// C. HISTORY SERIES
// =====================================================================
// C1: slot-over-slot moves excluding transition rows (the settlement step is not a move)
const moves = [], c1top = [];
for (const [id, rows] of Object.entries(histBy)) {
  const rs = rows.filter((h) => h.source !== 'transition');
  for (let i = 1; i < rs.length; i++) {
    const a = rs[i - 1], b = rs[i];
    const va = num(a.probability ?? a.dominant_prob), vb = num(b.probability ?? b.dominant_prob);
    if (!finite(va) || !finite(vb)) continue;
    if (a.dominant_outcome && b.dominant_outcome && a.dominant_outcome !== b.dominant_outcome) continue; // lead change: not the same quantity
    const gapH = (slotMs(b) - slotMs(a)) / H;
    const dv = Math.abs(vb - va);
    moves.push({ dv, gapH, src: b.source });
    c1top.push({ id, from: `${a.snapshot_date}/${a.snapshot_hour}`, to: `${b.snapshot_date}/${b.snapshot_hour}`, va, vb, dv: +dv.toFixed(4), src: `${a.source}->${b.source}`, gapH });
  }
}
const adj = moves.filter((m) => m.gapH <= 24);
sig('C1', 'slot-over-slot |Δprob| (≤24h gaps, transition rows excluded, same lead)', {
  all: dist(adj.map((m) => m.dv)), cron: dist(adj.filter((m) => m.src === 'cron').map((m) => m.dv)),
  over_0_20: adj.filter((m) => m.dv > 0.2).length, over_0_30: adj.filter((m) => m.dv > 0.3).length, over_0_45: adj.filter((m) => m.dv > 0.45).length,
  top: c1top.filter((x) => x.gapH <= 24).sort((a, b) => b.dv - a.dv).slice(0, 10),
});
// C2: exact 0.5 history points (fabrication residue) and frozen series (identical value N slots running) on watched OPEN
const c2half = history.filter((h) => num(h.probability) === 0.5 || num(h.dominant_prob) === 0.5).map((h) => ({ id: h.market_id, d: `${h.snapshot_date}/${h.snapshot_hour}`, src: h.source }));
const frozen = [];
for (const id of watched) {
  const rs = (histBy[id] || []).filter((h) => h.source === 'cron');
  let run = 1, best = 1;
  for (let i = 1; i < rs.length; i++) {
    const va = num(rs[i - 1].probability ?? rs[i - 1].dominant_prob ?? rs[i - 1].implied_median);
    const vb = num(rs[i].probability ?? rs[i].dominant_prob ?? rs[i].implied_median);
    run = va !== null && va === vb ? run + 1 : 1; best = Math.max(best, run);
  }
  frozen.push({ id, longest_identical_run: best, rows: rs.length, lifecycle: latestBy[id]?.lifecycle_state });
}
sig('C2', 'history residue: exact-0.5 points; longest identical-value run per watched market', { half_points: c2half.length, half_sample: c2half.slice(0, 8), frozen });
// C3: slot coverage — watched markets, missing 02/18 slots since first cron row (excl. resolved)
const c3 = [];
for (const id of watched) {
  const rs = (histBy[id] || []).filter((h) => h.source === 'cron' || h.source === 'transition');
  if (!rs.length) { c3.push({ id, missing: null, note: 'no cron rows' }); continue; }
  const have = new Set(rs.map((h) => `${h.snapshot_date}/${h.snapshot_hour}`));
  // watched-since gate: slots before the CURRENT watch began are not owed (a market can be re-watched)
  const first = Math.max(slotMs(rs[0]), watchedSince[id]); const last = latestBy[id]?.lifecycle_state === 'RESOLVED' ? slotMs(rs[rs.length - 1]) : NOW;
  let expected = 0, missing = [];
  for (let t = first; t <= last; t += H) {
    const d = new Date(t); const hr = d.getUTCHours(); if (hr !== 2 && hr !== 18) continue;
    expected++; const k = `${d.toISOString().slice(0, 10)}/${hr}`; if (!have.has(k)) missing.push(k);
  }
  c3.push({ id, expected, missing: missing.length, recent_missing: missing.slice(-5) });
}
sig('C3', 'slot coverage on watched markets (02/18 UTC since first cron row)', { rows: c3 });

// =====================================================================
// D. OPERATIONS / LEDGER
// =====================================================================
const d1 = markets.filter((m) => m.backfill_status === 'failed' || m.backfill_status === 'pending').map((m) => ({ id: m.id, status: m.backfill_status, w: watched.has(m.id), ageDays: +((NOW - Date.parse(m.created_at)) / (24 * H)).toFixed(1) }));
sig('D1', 'backfill_status failed/pending', { count: d1.length, rows: d1, all: tally(markets, (m) => String(m.backfill_status)) });
const durations = cron.filter((c) => c.completed_at).map((c) => (Date.parse(c.completed_at) - Date.parse(c.started_at)) / 1000);
const d2 = cron.filter((c) => c.status === 'started').map((c) => ({ id: c.id, started_at: c.started_at, ageMin: +((NOW - Date.parse(c.started_at)) / 60e3).toFixed(0) }));
sig('D2', 'cron_runs orphaned status=started; run duration distribution (s)', { orphans: d2, duration_s: dist(durations), status: tally(cron, (c) => c.status) });
const d3 = cron.filter((c) => c.status === 'truncated' || (c.failures || []).length || c.failed > 0).map((c) => ({ id: c.id, run: `${c.run_date}/${c.snapshot_hour}`, status: c.status, failed: c.failed, failures: (c.failures || []).slice(0, 3) }));
sig('D3', 'cron_runs truncated or with failures[]', { count: d3.length, rows: d3.slice(-15) });
// D4 meta: expected 02/18 slots since the first genuine ledger row vs present rows
const genuine = cron.filter((c) => c.run_date > '2000-01-01');
const first = genuine.length ? Date.parse(genuine[0].started_at) : null;
const haveSlots = new Set(genuine.map((c) => `${c.run_date}/${c.snapshot_hour}`));
const missingSlots = [];
if (first) for (let t = Math.ceil(first / H) * H; t <= NOW - H; t += H) {
  const d = new Date(t); const hr = d.getUTCHours(); if (hr !== 2 && hr !== 18) continue;
  const k = `${d.toISOString().slice(0, 10)}/${hr}`; if (!haveSlots.has(k)) missingSlots.push(k);
}
const dupSlots = Object.entries(tally(genuine, (c) => `${c.run_date}/${c.snapshot_hour}`)).filter(([, n]) => n > 1);
const lastRun = genuine.length ? genuine[genuine.length - 1] : null;
sig('D4', 'META: ledger completeness (expected 02/18 slots since first genuine row)', {
  first_row: genuine[0]?.started_at ?? null, last_row: lastRun?.started_at ?? null,
  hours_since_last: lastRun ? +((NOW - Date.parse(lastRun.started_at)) / H).toFixed(1) : null,
  missing_slots: missingSlots.length, missing_sample: missingSlots.slice(-10), duplicate_slots: dupSlots.slice(0, 10),
  total_watched_per_run: dist(genuine.map((c) => c.total)),
});

function tally(xs, f) { return xs.reduce((a, x) => ((a[f(x)] = (a[f(x)] || 0) + 1), a), {}); }

// ---- output ----
if (JSON_OUT) { console.log(JSON.stringify(R, null, 2)); process.exit(0); }
console.log(`Target: ${R.target} · ${R.at}`);
console.log('population', JSON.stringify(R.population));
for (const [id, s] of Object.entries(R.signatures)) {
  const { title, ...rest } = s;
  console.log(`\n[${id}] ${title}`);
  console.log(JSON.stringify(rest, null, 1).slice(0, 2500));
}
