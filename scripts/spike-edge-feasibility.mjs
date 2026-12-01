// scripts/spike-edge-feasibility.mjs — THROWAWAY feasibility spike for the edge screener (phase 1, Task 0).
// Read-only against public Polymarket APIs. No env, no writes, no auth. Prints one JSON object to stdout
// (progress goes to stderr). Usage: node scripts/spike-edge-feasibility.mjs > /tmp/spike.json
//
// Sections q1..q7 map to the questions in the plan's Task 0. Every number printed is measured at run time.
// q5 and q7 are doc-sourced (cited by URL, checked by hand); the script adds only the live data counts.

import { parseClobTokenIds } from '../core/fetch.js';
import { parseByDeadline } from '../core/categorical.js';
import { parseBucketLeg } from '../core/bucket.js';

const UA = 'prediction-index-spike/1.0 (read-only feasibility check)';
const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';
const log = (...a) => console.error('[spike]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();

const stats429 = { count: 0, retried: 0, statuses: {} };
const rlHeaders = {}; // any header whose name looks rate-limit related, last seen value

async function get(url, init = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { ...init, headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers || {}) } });
    stats429.statuses[res.status] = (stats429.statuses[res.status] || 0) + 1;
    for (const [k, v] of res.headers) if (/rate|limit|retry|throttle|quota/i.test(k)) rlHeaders[k] = v;
    if (res.status === 429 || res.status >= 500) {
      stats429.count += res.status === 429 ? 1 : 0;
      stats429.retried++;
      const ra = Number(res.headers.get('retry-after')) || 2 ** attempt * 1.5;
      log(`HTTP ${res.status} ${url.slice(0, 80)} — backing off ${ra}s`);
      await sleep(ra * 1000);
      continue;
    }
    return res;
  }
  throw new Error(`gave up after retries: ${url}`);
}

// ───────────── q1: gamma universe ─────────────
async function pageEvents(limit) {
  const events = [];
  let cursor = null;
  let pages = 0;
  let bytes = 0;
  const t0 = now();
  do {
    const qs = new URLSearchParams({ closed: 'false', active: 'true', limit: String(limit) });
    if (cursor) qs.set('after_cursor', cursor);
    const res = await get(`${GAMMA}/events/keyset?${qs}`);
    if (!res.ok) throw new Error(`events/keyset ${res.status}`);
    const txt = await res.text();
    bytes += txt.length;
    const j = JSON.parse(txt);
    events.push(...j.events);
    cursor = j.next_cursor || null;
    pages++;
    if (pages > 400) throw new Error('paging runaway');
  } while (cursor);
  return { events, pages, bytes, ms: Math.round(now() - t0) };
}

// Same-rules mask (plan Task 1): replace date-like and money/percent tokens with §
const MONTHS = '(?:january|february|march|april|may|june|july|august|september|october|november|december)';
function mask(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(new RegExp(`${MONTHS}\\s*(?:\\d{1,2}(?:st|nd|rd|th)?)?(?:,?\\s*\\d{4})?`, 'g'), '§')
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, '§')
    .replace(/\bq[1-4]\b\s*,?\s*(?:\d{4})?/g, '§')
    .replace(/\bend of \d{4}\b/g, '§')
    .replace(/\$\s?[\d,]+(?:\.\d+)?\s*(?:k|m|b|t|million|billion|trillion|thousand)?\b/g, '§')
    .replace(/-?\d+(?:\.\d+)?\s?%/g, '§')
    .replace(/\b(?:19|20)\d{2}\b/g, '§')
    .replace(/\s+/g, ' ')
    .trim();
}

function openLegs(ev) {
  return (ev.markets || [])
    .filter((m) => m.active && !m.closed && m.acceptingOrders !== false && parseClobTokenIds(m))
    .map((m) => ({ ...m, _tokens: parseClobTokenIds(m) }));
}

function classify(ev) {
  const legs = openLegs(ev);
  if (legs.length < 2) return { family: null, legs, why: 'lt2_open_legs' };
  const dl = legs.map((m) => parseByDeadline(m.question));
  if (dl.every(Boolean) && dl.every((d) => !d.yearless) && new Set(dl.map((d) => d.key)).size === legs.length) {
    return { family: 'deadline', legs };
  }
  const th = legs.map((m) => parseBucketLeg(m.question));
  if (th.every(Boolean)) {
    // single-bound ladder: finite hi XOR Infinity hi, same unit, distinct keys
    const single = th.every((b) => b.hi === Infinity || b.lo === 0 || b.lo === -Infinity);
    const dir = th.map((b) => (b.hi === Infinity ? 'above' : 'below'));
    const unit = new Set(th.map((b) => b.unit));
    const keys = th.map((b) => (b.hi === Infinity ? b.lo : b.hi));
    if (single && new Set(dir).size === 1 && unit.size === 1 && new Set(keys).size === legs.length) {
      return { family: 'threshold', legs };
    }
  }
  if (ev.negRisk === true) return { family: 'exclusive', legs };
  return { family: null, legs, why: 'no_structure' };
}

function sameRules(legs, family) {
  const srcEq = new Set(legs.map((m) => m.resolutionSource ?? '')).size === 1;
  if (!srcEq) return { pass: false, why: 'resolutionSource_differs' };
  if (family === 'exclusive') return { pass: true };
  const masked = new Set(legs.map((m) => mask(m.description)));
  return masked.size === 1 ? { pass: true } : { pass: false, why: 'description_differs_after_mask', nMasked: masked.size };
}

// ───────────── q3: books ─────────────
function bestAsk(book) {
  const ps = (book.asks || []).map((a) => Number(a.price));
  return ps.length ? Math.min(...ps) : null;
}
async function postBooks(tokens) {
  const t0 = now();
  const res = await get(`${CLOB}/books`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens.map((t) => ({ token_id: t }))),
  });
  const ms = Math.round(now() - t0);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, ms, body, text: body ? undefined : text.slice(0, 200), headers: Object.fromEntries([...res.headers].filter(([k]) => /content-encoding|content-length/i.test(k))) };
}

async function main() {
  const out = { measured_at: new Date().toISOString(), user_agent: UA };

  // q1
  log('q1: paging gamma events/keyset');
  const probe = {};
  for (const l of [50, 100, 200, 500]) {
    const res = await get(`${GAMMA}/events/keyset?closed=false&active=true&limit=${l}`);
    const j = await res.json();
    probe[l] = { status: res.status, returned: j.events?.length, has_next_cursor: !!j.next_cursor };
  }
  const legacy = await get(`${GAMMA}/events?active=true&closed=false&limit=100&offset=0`, { headers: { 'Accept-Encoding': 'gzip' } });
  const paged = await pageEvents(100);
  const { events } = paged;
  const ids = new Set(events.map((e) => e.id));
  const multiRaw = events.filter((e) => (e.markets || []).length >= 2);
  const multiOpen = events.filter((e) => openLegs(e).length >= 2);
  const tokensOf = (evs) => evs.flatMap((e) => openLegs(e).flatMap((m) => m._tokens));
  const universeTokens = [...new Set(tokensOf(multiOpen))];
  out.q1_gamma = {
    endpoint: 'GET /events/keyset?closed=false&active=true&limit=100&after_cursor=<next_cursor>',
    limit_probe: probe,
    legacy_events_offset_endpoint: { status: legacy.status, deprecation: legacy.headers.get('deprecation'), sunset: legacy.headers.get('sunset'), warning: legacy.headers.get('warning') },
    pages: paged.pages,
    decoded_json_bytes_total: paged.bytes,
    wall_ms: paged.ms,
    events_total: events.length,
    events_unique_ids: ids.size,
    events_with_ge2_markets_raw: multiRaw.length,
    events_with_ge2_open_legs: multiOpen.length,
    markets_in_multi_open_events: multiOpen.reduce((s, e) => s + openLegs(e).length, 0),
    tokens_in_multi_open_events: universeTokens.length,
    tokens_all_events_open_legs: new Set(tokensOf(events)).size,
    token_count_per_market_distribution: Object.fromEntries(Object.entries(multiOpen.flatMap((e) => openLegs(e)).reduce((a, m) => ((a[m._tokens.length] = (a[m._tokens.length] || 0) + 1), a), {}))),
  };

  // q2
  log('q2: field presence');
  const evs = events;
  const mks = events.flatMap((e) => e.markets || []);
  const mksMulti = multiOpen.flatMap((e) => openLegs(e));
  const present = (arr, f) => arr.filter((o) => o[f] !== undefined && o[f] !== null).length;
  const truthy = (arr, f) => arr.filter((o) => o[f] === true).length;
  const nonEmpty = (arr, f) => arr.filter((o) => typeof o[f] === 'string' && o[f].trim() !== '').length;
  const feeFields = ['feesEnabled', 'feeSchedule', 'feeType', 'makerBaseFee', 'takerBaseFee', 'fee_rate_bps'];
  out.q2_fields = {
    events_n: evs.length,
    markets_n_all: mks.length,
    markets_n_in_multi_open_events: mksMulti.length,
    event_fields: Object.fromEntries(['negRisk', 'enableNegRisk', 'negRiskAugmented', 'negRiskMarketID', 'resolutionSource', 'description', 'endDate'].map((f) => [f, { present: present(evs, f), true: truthy(evs, f), nonEmptyString: nonEmpty(evs, f) }])),
    market_fields_in_multi_open_events: Object.fromEntries(
      ['negRisk', 'negRiskOther', 'negRiskMarketID', 'resolutionSource', 'description', 'acceptingOrders', 'closed', 'active', 'clobTokenIds', 'endDate', 'groupItemTitle', 'enableOrderBook', 'orderPriceMinTickSize', 'orderMinSize', ...feeFields].map((f) => [f, { present: present(mksMulti, f), true: truthy(mksMulti, f), nonEmptyString: nonEmpty(mksMulti, f) }]),
    ),
    acceptingOrders_false_among_active_notclosed: mks.filter((m) => m.active && !m.closed && m.acceptingOrders === false).length,
    fee_field_names_seen_on_any_market: [...new Set(mks.flatMap((m) => Object.keys(m).filter((k) => /fee/i.test(k))))],
  };

  // q4
  log('q4: fees');
  const feeScheds = mksMulti.filter((m) => m.feesEnabled === true && m.feeSchedule);
  const noFee = mksMulti.filter((m) => m.feesEnabled === false || (m.feesEnabled == null && !m.feeSchedule));
  const feeKey = (m) => JSON.stringify({ rate: m.feeSchedule?.rate, exponent: m.feeSchedule?.exponent, takerOnly: m.feeSchedule?.takerOnly });
  const sched = {};
  for (const m of feeScheds) sched[feeKey(m)] = (sched[feeKey(m)] || 0) + 1;
  const feeTypes = {};
  for (const m of mksMulti) feeTypes[`${m.feesEnabled}|${m.feeType ?? 'none'}`] = (feeTypes[`${m.feesEnabled}|${m.feeType ?? 'none'}`] || 0) + 1;
  const withFee = feeScheds[0];
  const without = noFee.find((m) => m.acceptingOrders);
  const clobFeeRate = async (m) => {
    const t = m._tokens[0];
    const r = await get(`${CLOB}/fee-rate?token_id=${t}`);
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  out.q4_fees = {
    markets_with_feesEnabled_true: feeScheds.length,
    markets_with_fees_disabled_or_absent: noFee.length,
    feesEnabled_and_feeType_counts: feeTypes,
    feeSchedule_distribution: sched,
    sample_with_fee: withFee && { question: withFee.question, feesEnabled: withFee.feesEnabled, feeType: withFee.feeType, feeSchedule: withFee.feeSchedule, takerBaseFee: withFee.takerBaseFee, makerBaseFee: withFee.makerBaseFee, clob_fee_rate: await clobFeeRate(withFee) },
    sample_without_fee: without && { question: without.question, feesEnabled: without.feesEnabled, feeType: without.feeType, feeSchedule: without.feeSchedule ?? null, takerBaseFee: without.takerBaseFee, makerBaseFee: without.makerBaseFee, clob_fee_rate: await clobFeeRate(without) },
    legacy_takerBaseFee_value_counts: Object.fromEntries(Object.entries(mksMulti.reduce((a, m) => ((a[m.takerBaseFee] = (a[m.takerBaseFee] || 0) + 1), a), {}))),
    formula_from_docs: 'fee = C x feeRate x p x (1 - p); taker only (https://docs.polymarket.com/trading/fees). feeSchedule.exponent is documented only as "exponent applied to the price component". Whether it is (p(1-p))^exponent is NOT stated; every observed exponent value is listed in feeSchedule_distribution.',
    candidate_feeFn: 'feeFnOf(token) = feeSchedule.takerOnly && feesEnabled ? (p) => rate * Math.pow(p * (1 - p), exponent) : null  [per share; valid only if exponent is 1 in the sample; otherwise unknown]',
  };

  // q3 — batch probe then full sweep
  log('q3: /books batch probe');
  const probeSizes = [1, 50, 100, 200, 300, 500, 1000, 2000, 5000];
  const batchProbe = [];
  let largestOk = 1;
  for (const n of probeSizes) {
    if (n > universeTokens.length) { batchProbe.push({ n, skipped: 'more than universe tokens' }); continue; }
    const r = await postBooks(universeTokens.slice(0, n));
    const okLen = Array.isArray(r.body) ? r.body.length : null;
    batchProbe.push({ n, status: r.status, ms: r.ms, returned: okLen, error: r.status !== 200 ? (r.body ?? r.text) : undefined });
    if (r.status === 200) largestOk = Math.max(largestOk, n); else break;
    await sleep(300);
  }
  const batchSize = Math.min(largestOk, 500);
  log(`q3: sweeping ${universeTokens.length} tokens at batch ${batchSize}`);
  async function sweep(concurrency) {
    const batches = [];
    for (let i = 0; i < universeTokens.length; i += batchSize) batches.push(universeTokens.slice(i, i + batchSize));
    const books = new Map();
    const perBatchMs = [];
    let next = 0;
    const t0 = now();
    async function worker() {
      while (next < batches.length) {
        const b = batches[next++];
        const r = await postBooks(b);
        if (r.status !== 200 || !Array.isArray(r.body)) throw new Error(`books batch failed ${r.status}`);
        perBatchMs.push(r.ms);
        for (const bk of r.body) books.set(bk.asset_id, bk);
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker));
    return { books, wall_ms: Math.round(now() - t0), batches: batches.length, perBatchMs };
  }
  const seq = await sweep(1);
  await sleep(1000);
  const conc = await sweep(4);
  const missing = universeTokens.filter((t) => !seq.books.has(t));
  const emptyAsks = [...seq.books.values()].filter((b) => !(b.asks || []).length).length;
  const sortedDesc = [...seq.books.values()].filter((b) => (b.asks || []).length > 1).every((b) => Number(b.asks[0].price) >= Number(b.asks[b.asks.length - 1].price));
  const sortedAsc = [...seq.books.values()].filter((b) => (b.asks || []).length > 1).every((b) => Number(b.asks[0].price) <= Number(b.asks[b.asks.length - 1].price));
  const bodyBytes = JSON.stringify([...seq.books.values()]).length;
  const p = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  out.q3_clob = {
    endpoint: 'POST /books  body: [{"token_id":"<id>"}, ...]  (docs: https://docs.polymarket.com/api-reference/market-data/get-order-books-request-body)',
    batch_probe: batchProbe,
    largest_batch_ok_in_probe: largestOk,
    batch_size_used_in_sweep: batchSize,
    universe_tokens: universeTokens.length,
    books_returned: seq.books.size,
    tokens_missing_from_response: missing.length,
    books_with_empty_asks: emptyAsks,
    asks_sorted_descending_best_ask_is_last: sortedDesc,
    asks_sorted_ascending_by_price: sortedAsc,
    book_fields_seen: [...new Set([...seq.books.values()].flatMap((b) => Object.keys(b)))],
    approx_json_bytes_total: bodyBytes,
    sweep_sequential: { wall_ms: seq.wall_ms, batches: seq.batches, per_batch_ms_p50: p(seq.perBatchMs, 0.5), per_batch_ms_max: Math.max(...seq.perBatchMs) },
    sweep_concurrency_4: { wall_ms: conc.wall_ms, batches: conc.batches, per_batch_ms_p50: p(conc.perBatchMs, 0.5), per_batch_ms_max: Math.max(...conc.perBatchMs) },
    documented_rate_limit: '/books 500 req / 10s (https://docs.polymarket.com/api-reference/rate-limits)',
    http_429_count: stats429.count,
    status_counts_all_requests: stats429.statuses,
    rate_limit_headers_seen: rlHeaders,
  };

  // q8: where the universe's size comes from, and what a sports-excluded scan costs
  log('q8: universe breakdown by feeType + sweep without sports');
  const evFeeType = (e) => openLegs(e)[0]?.feeType ?? 'none';
  const byType = {};
  for (const e of multiOpen) {
    const t = evFeeType(e);
    const b = (byType[t] ||= { events: 0, markets: 0, tokens: 0 });
    b.events++;
    b.markets += openLegs(e).length;
    b.tokens += openLegs(e).reduce((s, m) => s + m._tokens.length, 0);
  }
  const nonSports = multiOpen.filter((e) => evFeeType(e) !== 'sports_fees_v3');
  const nonSportsTokens = [...new Set(nonSports.flatMap((e) => openLegs(e).flatMap((m) => m._tokens)))];
  const nsBatches = [];
  for (let i = 0; i < nonSportsTokens.length; i += batchSize) nsBatches.push(nonSportsTokens.slice(i, i + batchSize));
  let nsNext = 0;
  const nsT0 = now();
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (nsNext < nsBatches.length) {
      const r = await postBooks(nsBatches[nsNext++]);
      if (r.status !== 200) throw new Error(`books batch failed ${r.status}`);
    }
  }));
  const nsWall = Math.round(now() - nsT0);
  const nsHasMulti = nonSports.filter((e) => classify(e).family).length;
  out.q8_universe_breakdown = {
    by_feeType_of_first_open_leg: byType,
    sports_excluded: { events: nonSports.length, tokens: nonSportsTokens.length, batches: nsBatches.length, books_sweep_concurrency_4_wall_ms: nsWall, events_with_structure_family: nsHasMulti },
    note: 'Informational only (the plan scans everything). Gamma paging cost is unchanged by excluding sports because the exclusion is client-side.',
  };

  // q5 live data counts (semantics are doc-sourced)
  log('q5: negRisk live data');
  const negEvents = multiOpen.filter((e) => e.negRisk === true);
  const augmented = negEvents.filter((e) => e.negRiskAugmented === true);
  const otherLegs = negEvents.flatMap((e) => (e.markets || []).filter((m) => m.negRiskOther === true));
  const placeholderRe = /^(?:person|candidate|option|team|player|company|outcome|party)\s+[a-z0-9]{1,3}$/i;
  const placeholderLegs = negEvents.flatMap((e) => (e.markets || []).filter((m) => placeholderRe.test(String(m.groupItemTitle ?? '').trim())));
  out.q5_negrisk = {
    docs: [
      'https://docs.polymarket.com/concepts/negative-risk — "a mechanism for multi-outcome events where only one outcome can win"',
      'https://docs.polymarket.com/concepts/markets-events — "Exactly one market in the group resolves Yes, while every other market resolves No" (negative-risk group)',
      'https://docs.polymarket.com/concepts/negative-risk#augmented-negative-risk — outcomes can be added after the event starts; unnamed placeholders exist; unnamed correct outcome resolves to "Other"; "Only trade on named outcomes"',
    ],
    live: {
      multi_open_events: multiOpen.length,
      negRisk_true_events: negEvents.length,
      negRisk_true_and_negRiskAugmented_true: augmented.length,
      legs_with_negRiskOther_true_in_negRisk_events: otherLegs.length,
      events_with_a_negRiskOther_leg: negEvents.filter((e) => (e.markets || []).some((m) => m.negRiskOther === true)).length,
      legs_whose_groupItemTitle_looks_like_placeholder: placeholderLegs.length,
      placeholder_sample_titles: placeholderLegs.slice(0, 5).map((m) => m.groupItemTitle),
      negRisk_events_where_some_markets_not_negRisk: negEvents.filter((e) => (e.markets || []).some((m) => m.negRisk !== true)).length,
      negRisk_events_with_open_and_closed_legs_mixed: negEvents.filter((e) => (e.markets || []).some((m) => m.closed) && openLegs(e).length >= 2).length,
      augmented_events_sample: augmented.slice(0, 3).map((e) => ({ title: e.title, legs: (e.markets || []).length, open_legs: openLegs(e).length, other_legs: (e.markets || []).filter((m) => m.negRiskOther).length })),
    },
  };

  // q6 same-rules yield
  log('q6: same-rules guard');
  const fam = { deadline: { candidates: 0, pass: 0, fail: {} }, threshold: { candidates: 0, pass: 0, fail: {} }, exclusive: { candidates: 0, pass: 0, fail: {} } };
  const unclassified = {};
  const failSamples = [];
  for (const e of multiOpen) {
    const c = classify(e);
    if (!c.family) { unclassified[c.why] = (unclassified[c.why] || 0) + 1; continue; }
    const f = fam[c.family];
    f.candidates++;
    const r = sameRules(c.legs, c.family);
    if (r.pass) f.pass++;
    else {
      f.fail[r.why] = (f.fail[r.why] || 0) + 1;
      if (failSamples.length < 6 && r.why !== 'resolutionSource_differs') failSamples.push({ family: c.family, title: e.title, masked_variants: [...new Set(c.legs.map((m) => mask(m.description).slice(0, 140)))].slice(0, 2) });
    }
  }
  for (const k of Object.keys(fam)) fam[k].pass_pct = fam[k].candidates ? Math.round((1000 * fam[k].pass) / fam[k].candidates) / 10 : null;
  out.q6_same_rules = {
    note: 'Script reimplementation of the Task 1 rule on open legs only (active, not closed, acceptingOrders !== false, has clobTokenIds): resolutionSource equal; for deadline/threshold the description must be identical after masking dates, money, percents, years with §. exclusive checks resolutionSource only.',
    multi_open_events: multiOpen.length,
    unclassified_events: unclassified,
    families: fam,
    failing_description_samples: failSamples,
    resolutionSource_nonempty_in_multi_open_events: multiOpen.filter((e) => openLegs(e).some((m) => nonEmpty([m], 'resolutionSource'))).length,
  };

  // q7 — doc-sourced
  out.q7_vercel = {
    status: 'doc-sourced, not measurable from here',
    sources: [
      'https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing — Pro: 100 cron jobs/project, minimum interval once per minute, per-minute precision; Hobby: once per day',
      'https://vercel.com/docs/functions/configuring-functions/duration — fluid compute: default 300s on all plans; max 300s Hobby, 800s Pro/Enterprise; 1800s extended max (beta)',
    ],
    existing_repo_usage: 'app/api/snapshot/route.ts exports maxDuration = 60; app/api/backfill/route.ts maxDuration = 300; vercel.json crons are 2 daily snapshot entries',
  };

  out.http_summary = { status_counts: stats429.statuses, http_429_count: stats429.count, retries: stats429.retried };
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error('[spike] FAILED', e); process.exit(1); });
