// scripts/deadline-calibration-survey.mjs — READ-ONLY survey for time-CDF phase 2 (calibration on deadline ladders).
// Question: can deadline-ladder legs ever fill a calibration bin under the D32 rules (train n >= 200 AND test n >= 200,
// split at config.splitDate)? Reads DEV calibration_samples (prod holds the same backfill; prod egress is quota-bound),
// fetches the events with >= 2 sampled markets from gamma, and labels legs with the product's own text-only rules:
//   proven         = proveLadder (D37) curve leg
//   rules_verified = classifyEventStructure family 'deadline' (D33/D36)
//   by_wording     = >= 2 questions of the event say "by"/"before" (noisy upper bound)
// Resolved events have closed legs, which the classifier drops (it serves open boards), so legs are reopened in
// memory (active/closed/acceptingOrders only; text, dates and createdAt untouched). Descriptive only: no bin is a signal.
// Undercount: events with a single sampled market are not fetched.
// Usage (repo root, dev env in the shell like every verify script):
//   set -a; . <(sed 's/^export //' .env.local); set +a
//   node scripts/deadline-calibration-survey.mjs [--cache dir]     # cache makes re-runs resumable
// Exit: 0 survey printed; 1 fetch failures (re-run resumes from the cache) or wrong target.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { classifyEventStructure } from '../core/edges/structure.js';
import { proveLadder } from '../core/timing/proof.js';
import CONFIG from '../core/calibration/config.json' with { type: 'json' };

const die = (m) => { console.error(`deadline-calibration-survey: ${m}`); process.exit(1); };
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const CACHE = arg('--cache') ?? '.survey-cache';
mkdirSync(CACHE, { recursive: true });
const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) die('set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (dev) in the shell');
if (!url.includes('dxoyxjxc')) die(`refusing a non-dev target: ${new URL(url).host}`);
const UA = 'prediction-index/1.0 (calibration survey, read-only)';
const MIN = CONFIG.minN;

// 1. samples (few columns), paged with a count cross-check
const samplesFile = `${CACHE}/samples.json`;
let samples;
if (existsSync(samplesFile)) samples = JSON.parse(readFileSync(samplesFile, 'utf8'));
else {
  samples = []; let total = null;
  for (let off = 0; ; off += 1000) {
    const r = await fetch(`${url}/rest/v1/calibration_samples?select=market_id,event_id,horizon,category,band,price,outcome,split&order=market_id.asc,horizon.asc&offset=${off}&limit=1000`,
      { headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'count=exact' } });
    if (!r.ok) die(`samples ${r.status} ${await r.text()}`);
    total ??= Number(r.headers.get('content-range').split('/')[1]);
    const page = await r.json(); samples.push(...page);
    if (page.length < 1000) break;
  }
  if (samples.length !== total) die(`sample count mismatch ${samples.length} vs ${total}`);
  writeFileSync(samplesFile, JSON.stringify(samples));
}
const byEvent = new Map();
for (const s of samples) { if (!byEvent.has(s.event_id)) byEvent.set(s.event_id, new Set()); byEvent.get(s.event_id).add(s.market_id); }
const ids = [...byEvent].filter(([e, m]) => e != null && m.size >= 2).map(([e]) => String(e));

// 2. gamma events, batched by id (closed and open), cached
const eventsFile = `${CACHE}/events.json`;
const events = existsSync(eventsFile) ? JSON.parse(readFileSync(eventsFile, 'utf8')) : {};
async function get(u, tries = 4) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(u, { headers: { 'User-Agent': UA, Accept: 'application/json' } }); if (r.ok) return r.json(); if (i >= tries) throw new Error(String(r.status)); }
    catch (e) { if (i >= tries) throw e; }
    await new Promise((res) => setTimeout(res, 500 * 2 ** i));
  }
}
const slim = (e) => ({ id: String(e.id), slug: e.slug, negRisk: e.negRisk, markets: (e.markets ?? []).map((m) => ({
  id: String(m.id), question: m.question, description: m.description, outcomes: m.outcomes, clobTokenIds: m.clobTokenIds,
  endDate: m.endDate, createdAt: m.createdAt, startDate: m.startDate, volumeNum: m.volumeNum, groupItemTitle: m.groupItemTitle,
})) });
const todo = ids.filter((id) => !(id in events));
const BATCH = 20; const batches = [];
for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH));
let next = 0, done = 0; const failures = [];
async function worker() {
  while (next < batches.length) {
    const b = batches[next++];
    try {
      for (const closed of ['true', 'false']) {
        const left = b.filter((i) => !(i in events));
        if (!left.length) break;
        for (const e of await get(`https://gamma-api.polymarket.com/events?${left.map((i) => `id=${i}`).join('&')}&closed=${closed}&limit=${BATCH}`)) events[String(e.id)] = slim(e);
      }
      for (const i of b) if (!(i in events)) events[i] = null; // not served by gamma
    } catch (err) { failures.push(String(err?.message ?? err)); }
    if (++done % 100 === 0) { console.error(`batches ${done}/${batches.length}`); writeFileSync(eventsFile, JSON.stringify(events)); }
  }
}
await Promise.all(Array.from({ length: 5 }, worker));
writeFileSync(eventsFile, JSON.stringify(events));
if (failures.length) die(`${failures.length} gamma batches failed (re-run resumes from ${CACHE})`);

// 3. label legs with the product's rules
const reopen = (e) => ({ ...e, markets: e.markets.map((m) => ({ ...m, active: true, closed: false, acceptingOrders: true })) });
const BY = /\b(by|before)\b/i;
const label = {}; const counts = { candidates: ids.length, notServed: 0, byWordEvents: 0, rulesEvents: 0, provenEvents: 0 };
const NOW = Date.now();
for (const id of ids) {
  const e = events[id];
  if (!e) { counts.notServed++; continue; }
  const byLegs = e.markets.filter((m) => BY.test(m.question ?? ''));
  if (byLegs.length >= 2) { counts.byWordEvents++; for (const m of byLegs) label[m.id] = 'by_wording'; }
  const s = classifyEventStructure(reopen(e));
  if (s?.family !== 'deadline') continue;
  counts.rulesEvents++;
  for (const l of s.legs) label[String(l.marketId)] = 'rules_verified';
  const p = proveLadder(reopen(e), NOW);
  if (p) { counts.provenEvents++; for (const c of p.curve_legs ?? []) label[String(c.id)] = 'proven'; }
}
console.log(JSON.stringify({ samples: samples.length, events: byEvent.size, ...counts }));

// 4. tally per tier
const TIERS = { proven: ['proven'], rules_verified: ['proven', 'rules_verified'], by_wording: ['proven', 'rules_verified', 'by_wording'] };
for (const [tier, keep] of Object.entries(TIERS)) {
  const S = samples.filter((s) => keep.includes(label[s.market_id]));
  const bins = (kf) => { const m = new Map(); for (const s of S) { const k = kf(s); const v = m.get(k) ?? { train: 0, test: 0 }; v[s.split]++; m.set(k, v); } return m; };
  const pass = (m) => [...m.values()].filter((v) => v.train >= MIN && v.test >= MIN).length;
  const full = bins((s) => `${s.category}|${s.band}|${s.horizon}`), pooled = bins((s) => `${s.band}|${s.horizon}`);
  const train = S.filter((s) => s.split === 'train').length;
  console.log(`${tier}: ${S.length} samples, ${new Set(S.map((s) => s.market_id)).size} legs, ${new Set(S.map((s) => s.event_id)).size} events, train ${train}; `
    + `bins passing ${MIN}+${MIN}: ${pass(full)} of ${full.size} (category x band x horizon), ${pass(pooled)} of ${pooled.size} (band x horizon pooled)`);
}
