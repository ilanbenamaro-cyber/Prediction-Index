// scripts/dry/depth-survey.mjs — READ-ONLY one-off survey of executable book depth (PR 4.6, DQ P1-8, D14 re-survey).
//
// For each market in the survey set, fetches the gamma event, picks the DOMINANT leg the way confidence does (the
// most-traded open leg with a token, core/fetch.js leaderLeg), reads its CLOB `/books` entry and measures depth
// within ±1¢ / ±5¢ of the book's own mid (core/depth.js depthBands). Prints the distribution of the executable depth
// (the thinner half) at each band, gamma's aggregate `liquidity` beside it, and the tier counts under the thresholds
// currently in core/depth.js.
//
// Survey set: the markets on any watchlist on DEV (Supabase, read-only client: SELECTs only), topped up, when fewer
// than --min (default 20) are open, with a sample of live gamma boards (every 2nd of the top 200 open events by
// 24h volume, until --sample N, default 50, have a two-sided book), so the cut points are not set by a handful of markets.
//
//   node scripts/dry/depth-survey.mjs [--min 20] [--sample 50] [--json out.json]
//
// Writes nothing anywhere except the optional --json file. Exit: 0 = survey ran · 1 = fetch error · 2 = env missing.

import { writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { createReadOnlyClient } from '../../lib/read-only-client.mjs';
import { setHttpTransport, fetchEvent, parseClobTokenIds, leaderLeg } from '../../core/fetch.js';
import { createHttpTransport } from '../../lib/ingest/http.mjs';
import { depthBands, executableDepth, depthSignal } from '../../core/depth.js';

const UA = 'prediction-index/1.0 (depth survey, read-only)';
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const MIN = Number(arg('--min', 20));
const SAMPLE = Number(arg('--sample', 50));
const JSON_OUT = arg('--json', null);

const transport = createHttpTransport({ userAgent: UA });
setHttpTransport(transport);

// ── survey set 1: watched markets on dev (read-only) ──
const url = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('depth-survey: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing (load .env.local)');
  process.exit(2);
}
if (url.includes('pcmdavms')) {
  console.error('depth-survey: refusing the prod project; this survey reads dev only');
  process.exit(2);
}
const sb = createReadOnlyClient(createClient, url, key, { auth: { persistSession: false } }, { label: 'depth-survey' });
async function ids(table) {
  const { data, error } = await sb.from(table).select('market_id');
  if (error) {
    console.error(`depth-survey: ${table}: ${error.message}`);
    process.exit(1);
  }
  return data.map((r) => r.market_id);
}
const watchedIds = [...new Set([...(await ids('org_watchlist')), ...(await ids('personal_watchlist'))])];
const { data: mrows, error: merr } = await sb
  .from('markets')
  .select('id, config')
  .in('id', watchedIds.length ? watchedIds : ['__none__']);
if (merr) {
  console.error(`depth-survey: markets: ${merr.message}`);
  process.exit(1);
}
const watchedSlugs = mrows.map((m) => m.config?.event_slug ?? m.id).filter((s) => typeof s === 'string' && /[a-z]/.test(s));

/** One event → its dominant open leg's depth row, or a reason it has none. */
async function surveyEvent(slug, source) {
  let ev;
  try {
    ev = await fetchEvent(slug);
  } catch (e) {
    return { slug, source, skip: `gamma: ${e.message}` };
  }
  const legs = (ev?.markets ?? [])
    .filter((m) => m && m.closed !== true && m.acceptingOrders !== false && parseClobTokenIds(m))
    .map((m) => ({
      token_id: parseClobTokenIds(m)[0],
      volume: m.volume != null ? Number(m.volume) : null,
      volume_24hr: m.volume24hr != null ? Number(m.volume24hr) : null,
      gamma_liquidity: m.liquidity != null ? Number(m.liquidity) : null,
    }));
  if (legs.length === 0) return { slug, source, skip: 'no open leg with a token' };
  const lead = leaderLeg(legs);
  const body = await transport.postJson('https://clob.polymarket.com/books', [{ token_id: lead.token_id }]);
  const book = Array.isArray(body) ? body.find((b) => String(b?.asset_id) === String(lead.token_id)) : null;
  const d = depthBands(book);
  if (!d) return { slug, source, legs: legs.length, skip: book ? 'one-sided or crossed book' : 'no book returned', gamma_liquidity: lead.gamma_liquidity };
  return {
    slug,
    source,
    legs: legs.length,
    depth: d,
    near: executableDepth(d, '1c'),
    wide: executableDepth(d, '5c'),
    gamma_liquidity: lead.gamma_liquidity,
    tier: depthSignal({ depth: d })?.tier ?? null,
  };
}

const rows = [];
for (const s of watchedSlugs) rows.push(await surveyEvent(s, 'watched'));
const openWatched = rows.filter((r) => !r.skip).length;

// ── survey set 2: live gamma sample when too few watched markets are open ──
if (openWatched < MIN) {
  const top = [];
  for (const offset of [0, 100]) {
    // gamma caps a page at 100
    const page = await transport.getJson(
      `https://gamma-api.polymarket.com/events?active=true&closed=false&order=volume24hr&ascending=false&limit=100&offset=${offset}`,
    );
    if (Array.isArray(page)) top.push(...page);
  }
  const picked = top
    .filter((_, i) => i % 2 === 0)
    .map((e) => e.slug)
    .filter((s) => s && !watchedSlugs.includes(s));
  for (const s of picked) {
    if (rows.filter((r) => r.source === 'gamma_sample' && !r.skip).length >= SAMPLE) break;
    rows.push(await surveyEvent(s, 'gamma_sample'));
  }
}

// ── distribution ──
const q = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
};
const dist = (xs) => ({
  n: xs.length,
  p10: q(xs, 0.1),
  p25: q(xs, 0.25),
  p33: q(xs, 1 / 3),
  p50: q(xs, 0.5),
  p67: q(xs, 2 / 3),
  p75: q(xs, 0.75),
  p90: q(xs, 0.9),
  max: q(xs, 1),
});
const ok = rows.filter((r) => !r.skip);
const by = (src) => ok.filter((r) => src == null || r.source === src);
const summary = {
  at: new Date().toISOString(),
  target: `DEV ${new URL(url).hostname.split('.')[0]}`,
  watched_slugs: watchedSlugs.length,
  watched_with_depth: openWatched,
  gamma_sample: rows.filter((r) => r.source === 'gamma_sample').length,
  with_depth: ok.length,
  skipped: rows.filter((r) => r.skip).map((r) => ({ slug: r.slug, source: r.source, why: r.skip })),
  near_1c: { all: dist(by().map((r) => r.near)), watched: dist(by('watched').map((r) => r.near)), sample: dist(by('gamma_sample').map((r) => r.near)) },
  wide_5c: { all: dist(by().map((r) => r.wide)), watched: dist(by('watched').map((r) => r.wide)), sample: dist(by('gamma_sample').map((r) => r.wide)) },
  spread: dist(ok.map((r) => r.depth.spread)),
  gamma_liquidity: dist(ok.map((r) => r.gamma_liquidity).filter((x) => x != null)),
  tiers_now: ok.reduce((a, r) => ((a[r.tier] = (a[r.tier] ?? 0) + 1), a), {}),
};
const fmt = (x) => (x == null ? '—' : `$${Math.round(x).toLocaleString('en-US')}`);
const line = (name, d) =>
  console.log(
    `  ${name.padEnd(22)} n=${String(d.n).padStart(3)}  p10 ${fmt(d.p10)}  p25 ${fmt(d.p25)}  p33 ${fmt(d.p33)}  p50 ${fmt(d.p50)}  p67 ${fmt(d.p67)}  p75 ${fmt(d.p75)}  p90 ${fmt(d.p90)}  max ${fmt(d.max)}`,
  );
console.log(
  `depth-survey ${summary.at} · ${summary.target} · watched slugs ${summary.watched_slugs} (with a two-sided book: ${openWatched}) · gamma sample ${summary.gamma_sample}`,
);
console.log('executable depth = the thinner of the two halves, $ notional, dominant leg:');
line('±1¢ all', summary.near_1c.all);
line('±1¢ watched', summary.near_1c.watched);
line('±1¢ gamma sample', summary.near_1c.sample);
line('±5¢ all', summary.wide_5c.all);
line('±5¢ watched', summary.wide_5c.watched);
line('±5¢ gamma sample', summary.wide_5c.sample);
line('gamma liquidity (old)', summary.gamma_liquidity);
console.log(
  `  spread (¢)             p25 ${(summary.spread.p25 * 100).toFixed(1)}  p50 ${(summary.spread.p50 * 100).toFixed(1)}  p75 ${(summary.spread.p75 * 100).toFixed(1)}  p90 ${(summary.spread.p90 * 100).toFixed(1)}`,
);
console.log(`tiers under the core/depth.js thresholds: ${JSON.stringify(summary.tiers_now)}`);
console.log(`skipped ${summary.skipped.length}: ${summary.skipped.map((s) => `${s.slug} (${s.why})`).join('; ') || 'none'}`);
if (JSON_OUT) {
  writeFileSync(JSON_OUT, JSON.stringify({ summary, rows }, null, 2));
  console.log(`wrote ${JSON_OUT}`);
}
