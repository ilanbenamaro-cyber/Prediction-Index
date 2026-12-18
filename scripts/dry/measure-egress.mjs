// scripts/dry/measure-egress.mjs — READ-ONLY yardstick: Supabase (PostgREST) response egress of each cron's and
// page's SELECTs, replayed with the app's own query builders (supabase-js + the lib/ read functions, given a
// client whose fetch is metered). Every call runs twice: Accept-Encoding identity, then gzip; WIRE body bytes are
// counted before any decompression (node:https, manual decode). Writes are impossible: the metered fetch throws on
// any method other than GET/HEAD, or POST to an allow-listed read-only RPC (assertReadOnly).
//
//   node scripts/dry/measure-egress.mjs [--prod] [--only <prefix>] [--downloads <n/day>] [--runs <n/day>] [--cal-downloads <n/day>] [--json <file>]
//
// Universe read path (plan 2.3, migration 0030, sharded): every minute the scan reads the pointer and the cal row
// filtered to `version <> cached` (empty while cal is unchanged). Per universe run that changed anything (--runs,
// default 96): the pointer's manifest, the cal payload (--cal-downloads, default 96) and only the changed pieces.
// scan.universe.chunks downloads the WHOLE stored universe once (sharded: all 65 pieces; combined: every chunk) and
// projects it at --downloads full-universe equivalents/day: default 96 (combined, every run changed the version).
// For the sharded layout pass --downloads = runs × changed pieces / 65 (measured 2026-12-18 from three live gamma
// walks 15 min apart: 8 and 5 of 65 pieces changed -> 96 × 6.5 / 65 ≈ 9.6). Without 0030 the manifest / cal calls
// are skipped and say so (the combined layout then carries cal inside the chunks).
//
// Score read path (perf 2.8, settled-first): score.readUnscoredLegs (anchors + anchor-event leg ids) and
// score.readChosenLogs (events only for the signals gamma says are settled; the gamma pass is a public GET, not
// metered); score.readUnscoredLogOld (perDay 0) is the replaced whole-log read, kept as the before figure.
//
// dev (default) = shell env SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY; --prod = .env.prod (scripts/operator-env.mjs).
// Exit 1 if any call errored (totals are then lower bounds), else 0.
import https from 'node:https';
import http from 'node:http';
import zlib from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { resolveTarget, operatorClients } from '../operator-env.mjs';
import { assertReadOnly, rowsFromContentRange, project, fmtBytes, toMiB, toGiB } from './egress-math.mjs';
import { readCurrent, isMissingTable } from '../../lib/edges-store.mjs';
import { isSharded } from '../../lib/universe-codec.mjs';
import { readCalCurrent, readLatestBins, readAggregates, readCalibrationCounts } from '../../lib/calibration-store.mjs';
import { readLiveScores, readUnscoredSignalLogs, readUnscoredLegs, readSignalLogsFor, readSignalLogs } from '../../lib/record-store.mjs';
import { chooseSettled } from '../../lib/score-run.mjs';
import { createPoller } from '../../lib/ingest/poller.mjs';
import { readAllPages } from '../../lib/screener-format.mjs';
import { keysetAll, readDisplays, readRecordCounts, planDisplayBackfill } from '../../lib/record-display-store.mjs';
import { SCORE_LIGHT_COLS } from '../../lib/record-page-read.mjs';
import { readOpportunitiesData, checkCacheEntrySize } from '../../lib/opportunities-list-read.mjs';
import { flags } from '../../lib/flags.mjs';

// lib/calibration-store.mjs readAggregates, lib/record-display-store.mjs readRecordCounts and the home page's
// opened_counts / calibration_bins_summary (lib/opportunities-list-read.mjs, 0027) — all `language sql stable`
const ALLOWED_RPC = ['calibration_aggregates', 'calibration_counts', 'record_counts', 'opened_counts', 'calibration_bins_summary'];

const { rest, banner } = resolveTarget(process.argv.slice(2));
const opt = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : d; };
const ONLY = opt('--only', '');
const JSON_OUT = opt('--json', null);
const DOWNLOADS = Number(opt('--downloads', 96));
if (!Number.isFinite(DOWNLOADS) || DOWNLOADS < 0) { console.error('--downloads must be a number >= 0'); process.exit(2); }
const RUNS = Number(opt('--runs', 96));
if (!Number.isFinite(RUNS) || RUNS < 0) { console.error('--runs must be a number >= 0'); process.exit(2); }
const CAL_DOWNLOADS = Number(opt('--cal-downloads', 96));
if (!Number.isFinite(CAL_DOWNLOADS) || CAL_DOWNLOADS < 0) { console.error('--cal-downloads must be a number >= 0'); process.exit(2); }

// ── metered fetch ────────────────────────────────────────────────────────────────────────────────────────
const meter = { on: false, enc: 'identity', bytes: 0, reqs: 0, rows: 0, inflight: 0 };

function rawRequest(target, method, headers, body) {
  const u = new URL(target);
  const lib = u.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method, headers }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(180_000, () => req.destroy(new Error('client timeout 180s')));
    if (body != null) req.write(body);
    req.end();
  });
}

function decode(raw, enc) {
  if (!raw.length || !enc || enc === 'identity') return raw;
  if (enc === 'gzip') return zlib.gunzipSync(raw);
  if (enc === 'br') return zlib.brotliDecompressSync(raw);
  if (enc === 'deflate') return zlib.inflateSync(raw);
  throw new Error(`unexpected content-encoding ${enc}`);
}

async function meteredFetch(input, init = {}) {
  const target = typeof input === 'string' ? input : input.url;
  const method = String(init.method ?? input.method ?? 'GET').toUpperCase();
  assertReadOnly(method, target, ALLOWED_RPC);
  const headers = Object.fromEntries(new Headers(init.headers ?? input.headers ?? {}).entries());
  headers['accept-encoding'] = meter.enc;
  const body = init.body == null ? null : typeof init.body === 'string' ? init.body : Buffer.from(await new Response(init.body).arrayBuffer());
  if (body != null) headers['content-length'] = String(Buffer.byteLength(body));
  meter.inflight++;
  let res;
  try { res = await rawRequest(target, method, headers, body); } finally { meter.inflight--; }
  if (meter.on) { meter.bytes += res.raw.length; meter.reqs++; if (method !== 'HEAD') meter.rows += rowsFromContentRange(res.headers['content-range']); }
  const out = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (['content-encoding', 'content-length', 'transfer-encoding'].includes(k)) continue;
    for (const x of [].concat(v)) out.append(k, x);
  }
  const nullBody = method === 'HEAD' || [204, 205, 304].includes(res.status);
  return new Response(nullBody ? null : decode(res.raw, res.headers['content-encoding']), { status: res.status, headers: out });
}

const { sr: client } = operatorClients(process.argv.slice(2), { label: 'measure-egress', allowRpc: ALLOWED_RPC, fetch: meteredFetch }); // read-only: client + transport guard
const ok = ({ data, error, count }) => { if (error) throw Object.assign(new Error(error.message), { code: error.code }); return data ?? count; };
const quiet = async (fn) => { const was = meter.on; meter.on = false; try { return await fn(); } finally { meter.on = was; } };

// ── shared context (read unmetered once, reused) ─────────────────────────────────────────────────────────
const ctx = {};
const pointer = () => ctx.pointer ??= quiet(async () => ok(await client.from('scan_universe')
  .select('version,sha256,chunk_count,refreshed_at').eq('id', 1).maybeSingle()));
// the pointer with its manifest (0030); null manifest when the column is missing or the layout is combined
const manifestPointer = () => ctx.manifest ??= quiet(async () => {
  const r = await client.from('scan_universe').select('version,sha256,chunk_count,refreshed_at,manifest').eq('id', 1).maybeSingle();
  return r.error ? { ...(await pointer()), manifest: null } : ok(r);
});
// the live cal row (0030) for the pointer's version; null when the table is missing or holds no row for it
const calRow = () => ctx.calRow ??= quiet(async () => {
  const p = await pointer();
  const r = await client.from('scan_universe_cal').select('version').eq('universe_version', p?.version ?? '').maybeSingle();
  if (r.error && isMissingTable(r.error)) return { missing: true };
  return { missing: false, row: ok(r) };
});
const noCalTable = () => console.error('  scan_universe_cal missing (0030 not applied): split-layout cal call skipped, cal rides in the chunks');
const liveScores = () => ctx.live ??= quiet(() => readLiveScores(client));
// the settled-first choice (perf 2.8): leg ids (unmetered) + ONE gamma pass (public GET, not Supabase egress)
const scoreChosen = () => ctx.chosen ??= (async () => {
  const live = await liveScores();
  const legs = await quiet(() => readUnscoredLegs(live, client));
  const ids = [...new Set(legs.flatMap((g) => g.legIds ?? []))];
  const markets = await createPoller().getClosedMarkets(ids);
  const pick = chooseSettled(legs, live, markets, new Set(ids), Date.now());
  console.error(`  score: ${legs.length} unscored anchored signals, ${ids.length} leg ids, ${pick.chosen.size} chosen, ${pick.skippedOpen} open`);
  return pick.chosen;
})();
const watchedIds = () => ctx.watched ??= quiet(async () => {
  const [pw, ow] = await Promise.all([client.from('personal_watchlist').select('market_id'), client.from('org_watchlist').select('market_id')]);
  return [...new Set([...ok(pw), ...ok(ow)].map((r) => r.market_id))];
});
// writeScan's read-back. JS writer (FLAG_SCAN_RPC=off): the full logged state of every carried id (≈ every current id),
// `.in` chunks of 200 (lib/signal-log-store.mjs readLogged). log_scan RPC (0029, default): nothing — carried logged
// states stay server-side and closed events take the logged row server-side.
const reread = async (table, loggedCol) => {
  if (flags.scanRpc) return;
  const ids = await quiet(() => readAllPages((from, to) => client.from(table).select('id').order('id').range(from, to)));
  for (let i = 0; i < ids.length; i += 200) {
    ok(await client.from(table).select(`id,${loggedCol}`).in('id', ids.slice(i, i + 200).map((r) => r.id)));
  }
};
const opened = (table, idCol, since) => readAllPages((from, to) => client.from(table).select(`seq, ${idCol}`)
  .eq('kind', 'opened').gte('at', since).order('seq').range(from, to));
const SCORE_COLS = 'id, kind, signal_id, basis, event_seq, status, reason, legs, resolution_sha256, shares, cost, '
  + 'fees, paid, pnl, ret, promised_met, won, scored_at, supersedes';
const binsConfirm = async () => ok(await client.from('calibration_bins').select('version').order('built_at', { ascending: false }).limit(1));

// ── the calls: [name, kind, perDay, fn, note?] ───────────────────────────────────────────────────────────
const CALLS = [
  // /api/scan, every minute (lib/scan-run.mjs -> lib/edges-store.mjs / lib/calibration-store.mjs)
  ['scan.universe.pointer', 'cron', 1440, async () => ok(await client.from('scan_universe')
    .select('version,sha256,chunk_count,refreshed_at').eq('id', 1).maybeSingle())],
  ['scan.universe.chunks', 'cron', DOWNLOADS, async () => {
    const p = await manifestPointer();
    if (!p?.version) throw new Error('no versioned universe pointer');
    if (isSharded(p)) {
      const versions = [...new Set([...p.manifest.shards, p.manifest.fee].map((e) => e.version))];
      for (let i = 0; i < versions.length; i += 20) {
        for (let from = 0; ; from += 20) {
          const rows = ok(await client.from('scan_universe_chunks').select('version,idx,data').in('version', versions.slice(i, i + 20))
            .order('version', { ascending: true }).order('idx', { ascending: true }).range(from, from + 19));
          if (rows.length < 20) break;
        }
      }
      return;
    }
    for (let from = 0; from < p.chunk_count; from += 5) {
      ok(await client.from('scan_universe_chunks').select('idx,data').eq('version', p.version)
        .order('idx', { ascending: true }).range(from, from + 4));
    }
  }, `per FULL universe download; ${DOWNLOADS} full-universe equivalents/day assumed (--downloads; sharded ≈ runs × changed pieces / 65)`],
  ['scan.universe.manifest', 'cron', RUNS, async () => {
    const p = await manifestPointer();
    if (!isSharded(p)) return console.error('  no sharded manifest (0030 not applied or combined layout): manifest call skipped');
    ok(await client.from('scan_universe').select('version,sha256,chunk_count,refreshed_at,manifest').eq('id', 1).maybeSingle());
  }, `the pointer's manifest, once per changed universe; ${RUNS}/day assumed (--runs)`],
  ['scan.universe.calUnchanged', 'cron', 1440, async () => {
    const p = await pointer(), cr = await calRow();
    if (cr.missing) return noCalTable();
    if (!cr.row) throw new Error('no scan_universe_cal row for the live version');
    ok(await client.from('scan_universe_cal').select('version,sha256,data').eq('universe_version', p.version).neq('version', cr.row.version));
  }, 'per-minute cal read while the cal version is unchanged (empty response)'],
  ['scan.universe.calRow', 'cron', CAL_DOWNLOADS, async () => {
    const p = await pointer(), cr = await calRow();
    if (cr.missing) return noCalTable();
    ok(await client.from('scan_universe_cal').select('version,sha256,data').eq('universe_version', p.version));
  }, `cal payload when its version moved; ${CAL_DOWNLOADS}/day assumed (--cal-downloads)`],
  ['scan.edges.readCurrent', 'cron', 1440, () => readCurrent(client)],
  ['scan.edges.writeScanReread', 'cron', 1440, () => reread('edges_current', 'logged_edge'), flags.scanRpc ? 'log_scan RPC: 0' : 'JS writer (FLAG_SCAN_RPC=off)'],
  ['scan.cal.readCurrent', 'cron', 1440, () => readCalCurrent(client), 'only with CALIBRATION_SCAN=on'],
  ['scan.cal.writeScanReread', 'cron', 1440, () => reread('calibration_current', 'logged_signal'), `only with CALIBRATION_SCAN=on; ${flags.scanRpc ? 'log_scan RPC: 0' : 'JS writer'}`],
  // /api/universe, every 15 min (lib/universe-run.mjs; writeUniverse's confirm reads replayed against the live version)
  ['universe.readLatestBins', 'cron', 96, () => readLatestBins(client), 'only with CALIBRATION_SCAN=on'],
  ['universe.writeConfirm', 'cron', 96, async () => {
    const p = await pointer();
    const cr = await calRow();
    if (!cr.missing) ok(await client.from('scan_universe_cal').select('universe_version').limit(1)); // layout probe
    if (cr.missing) {
      ok(await client.from('scan_universe_chunks').select('idx').eq('version', p?.version ?? '')); // combined confirm
      ok(await client.from('scan_universe').select('version').eq('id', 1).maybeSingle()); // previous pointer
    } else {
      ok(await client.from('scan_universe').select('version,chunk_count,manifest').eq('id', 1).maybeSingle()); // previous pointer
      await readAllPages((from, to) => client.from('scan_universe_chunks').select('version,idx').order('version').order('idx').range(from, to)); // stored pieces
    }
    if (!cr.missing) ok(await client.from('scan_universe_cal').select('version').eq('universe_version', p?.version ?? '').maybeSingle());
    ok(await client.from('scan_universe').select('version,chunk_count').eq('id', 1).maybeSingle()); // confirm pointer
  }, 'lib/edges-store.mjs writeUniverseSplit reads (writes are not egress)'],
  // /api/score, hourly (lib/score-run.mjs -> lib/record-store.mjs)
  ['score.readLiveScores', 'cron', 24, async () => { ctx.live = Promise.resolve(await readLiveScores(client)); }],
  // settled-first (perf 2.8): anchors + the anchor events' leg ids (->>marketId windows), then events for the chosen only
  ['score.readUnscoredLegs', 'cron', 24, async () => readUnscoredLegs(await liveScores(), client),
    'anchors + leg market ids of every unscored anchored signal'],
  ['score.readChosenLogs', 'cron', 24, async () => { const only = await scoreChosen(); return readSignalLogsFor(await liveScores(), only, client); },
    'light events + chosen full payloads, ONLY for signals with every leg settled (or a live pending row)'],
  ['score.readUnscoredLogOld', 'cron', 0, async () => readUnscoredSignalLogs(await liveScores(), client),
    'reference: the pre-2.8 whole-log read (every unscored signal), no longer run'],
  ['score.insertReread', 'cron', 24, () => readLiveScores(client),
    'insertScores re-reads live scores once per slice with rows; 1/run assumed (0..10 real)'],
  ['score.displayBackfill', 'cron', 24, () => planDisplayBackfill({}, client),
    'read half of the 300-row display back-fill (0024); 0 once every score has a display row'],
  // /api/calibration-refresh, daily (lib/calibration-refresh-run.mjs -> lib/calibration-store.mjs)
  ['refresh.filterUnprocessed', 'cron', 1, async () => {
    const ids = await quiet(async () => ok(await client.from('calibration_markets').select('market_id')
      .order('market_id', { ascending: false }).limit(200)));
    ok(await client.from('calibration_markets').select('market_id').in('market_id', ids.map((r) => String(r.market_id))));
  }, 'ONE 200-id chunk with ledger ids (real ids come from gamma; chunk count varies)'],
  ['refresh.readAggregates', 'cron', 1, () => readAggregates(client)],
  ['refresh.counts', 'cron', 1, () => readCalibrationCounts(client)],
  ['refresh.writeBinsConfirm', 'cron', 1, binsConfirm],
  // /api/snapshot, 2x daily (lib/market-history.mjs + lib/cache.mjs readCache per watched market)
  ['snapshot.watchlists', 'cron', 2, async () => {
    ok(await client.from('personal_watchlist').select('market_id'));
    ok(await client.from('org_watchlist').select('market_id'));
  }],
  ['snapshot.dedupAndBackfill', 'cron', 2, async () => {
    const ids = await watchedIds();
    if (!ids.length) return;
    ok(await client.from('market_history').select('market_id').eq('snapshot_date', new Date().toISOString().slice(0, 10))
      .eq('snapshot_hour', 18).in('market_id', ids));
    ok(await client.from('markets').select('id, backfill_status').in('id', ids));
  }],
  ['snapshot.readCache', 'cron', 2, async () => {
    for (const id of await watchedIds()) {
      await Promise.all([client.from('market_latest').select('*').eq('market_id', id).maybeSingle().then(ok),
        client.from('markets').select('*').eq('id', id).maybeSingle().then(ok)]);
    }
  }, 'readCache for every watched market (cache-hit path; misses add Polymarket + writes)'],
  // pages, per view
  // / (lib/opportunities-list-read.mjs, 0027): narrowed edges_list / calibration_list + opened_counts() (24 h, current
  // ids, grouped in SQL) + calibration_bins_summary() + last event; one 30 s cached entry shared by /, /markets and
  // every market sidebar, so this runs at most twice a minute per instance, not per view. Without 0027 (or 0023) it
  // measures the loud fallback (old reads), logged as OPPORTUNITIES FALLBACK.
  ['page.home.opportunities', 'page', 0, async () => {
    const d = await readOpportunitiesData(client, { log: (m) => console.error(`  ${m}`) });
    const bytes = checkCacheEntrySize(d, (m) => console.error(`  ${m}`));
    console.error(`  page.home.opportunities: source=${d.source} edges=${d.edgeRows.length} cal=${d.calRows.length} cache entry ≈ ${fmtBytes(bytes)} (limit 2 MiB)`);
  }],
  // the pre-PR-1.4 read (full edge/signal JSON with booksUsed), for before/after
  ['page.homeOld.opportunities', 'page', 0, async () => {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    await Promise.all([
      readAllPages((from, to) => client.from('edges_current').select('id, edge, first_seen_at, updated_at').order('id').range(from, to)),
      readAllPages((from, to) => client.from('calibration_current').select('id, signal, first_seen_at, updated_at').order('id').range(from, to)),
      opened('edge_events', 'edge_id', since), opened('calibration_events', 'signal_id', since),
      client.from('calibration_bins').select('version, market_count, bins').order('built_at', { ascending: false }).limit(1).then(ok),
      client.from('edge_events').select('at').order('seq', { ascending: false }).limit(1).then(ok),
    ]);
  }],
  // /track-record (lib/record-page-read.mjs): light score rows + display rows + record_counts(); cached 5 min
  ['page.trackRecord.scores', 'page', 0, () => keysetAll(client, 'signal_scores', 'id', SCORE_LIGHT_COLS)],
  ['page.trackRecord.displays', 'page', 0, () => readDisplays(client)],
  ['page.trackRecord.counts', 'page', 0, () => readRecordCounts(client)],
  // the pre-0024 read (the page's loud fallback while 0024 is not applied)
  ['page.trackRecordOld.scores', 'page', 0, () => readAllPages((from, to) => client.from('signal_scores').select(SCORE_COLS).order('id').range(from, to))],
  ['page.trackRecordOld.signalLogs', 'page', 0, () => readSignalLogs(client)],
  ['page.markets.calScreener', 'page', 0, async () => {
    await readAllPages((from, to) => client.from('calibration_current').select('id, signal, updated_at').order('id').range(from, to));
    ok(await client.from('calibration_bins').select('version,built_at,market_count,sample_count,watermark,config')
      .order('built_at', { ascending: false }).limit(1));
  }],
].map(/** @param {any[]} c */ ([name, kind, perDay, fn, note]) => ({
  name: /** @type {string} */ (name), kind: /** @type {string} */ (kind), perDay: /** @type {number} */ (perDay),
  fn: /** @type {() => Promise<any>} */ (fn), note: /** @type {string|undefined} */ (note),
}));

// ── run ──────────────────────────────────────────────────────────────────────────────────────────────────
async function measure(fn, enc) {
  Object.assign(meter, { on: true, enc, bytes: 0, reqs: 0, rows: 0 });
  const t0 = Date.now();
  let error = null;
  try { await fn(); } catch (e) { error = `${e?.code ? `${e.code} ` : ''}${e?.message ?? e}`; }
  // a rejected Promise.all leaves sibling page loops running (as it would in the route): drain them into THIS call
  for (let idle = 0; idle < 20; idle = meter.inflight ? 0 : idle + 1) await new Promise((r) => setTimeout(r, 25));
  meter.on = false;
  return { bytes: meter.bytes, reqs: meter.reqs, rows: meter.rows, ms: Date.now() - t0, error };
}

console.log(banner.replace(/ · links → .*/, ''));
console.log(`Read-only egress measurement · ${new Date().toISOString()} · chunk downloads/day = ${DOWNLOADS} · cal downloads/day = ${CAL_DOWNLOADS}${ONLY ? ` · only ${ONLY}*` : ''}\n`);
const results = [];
for (const c of CALLS.filter((x) => x.name.startsWith(ONLY))) {
  const plain = await measure(c.fn, 'identity');
  const gz = await measure(c.fn, 'gzip');
  const error = [plain.error && `[identity] ${plain.error}`, gz.error && `[gzip] ${gz.error}`].filter(Boolean).join(' ; ') || null;
  results.push({ name: c.name, kind: c.kind, perDay: c.perDay, note: c.note ?? null, rows: plain.rows, reqs: plain.reqs,
    plain: plain.bytes, gzip: gz.bytes, msPlain: plain.ms, msGzip: gz.ms, error });
  process.stderr.write(`  ${c.name} ${error ? 'ERROR' : 'ok'}\n`);
}

const P = project(results);
const pad = (s, n, left = false) => (left ? String(s).padEnd(n) : String(s).padStart(n));
console.log(`${pad('call', 30, true)}${pad('rows', 9)}${pad('reqs', 6)}${pad('plain', 12)}${pad('gzip', 12)}${pad('ms', 8)}`
  + `${pad('/day', 7)}${pad('plain/day', 12)}${pad('gzip/day', 12)}`);
for (const r of P.rows) {
  if (r.error) console.log(`${pad(r.name, 30, true)}  ERROR ${r.error}  (partial: ${fmtBytes(r.plain)} plain, ${r.reqs} req)`);
  const day = r.kind === 'cron';
  console.log(`${pad(r.name, 30, true)}${pad(r.rows, 9)}${pad(r.reqs, 6)}${pad(fmtBytes(r.plain), 12)}${pad(fmtBytes(r.gzip), 12)}`
    + `${pad(r.msPlain, 8)}${pad(day ? r.perDay : 'view', 7)}${pad(day ? fmtBytes(r.plainDay) : '-', 12)}${pad(day ? fmtBytes(r.gzipDay) : '-', 12)}`
    + `${r.note ? `   (${r.note})` : ''}`);
}
const lb = (x) => (x ? '  [LOWER BOUND: a call errored]' : '');
console.log(`\nCRONS per day: plain ${toMiB(P.cron.plain).toFixed(1)} MiB = ${toGiB(P.cron.plain).toFixed(3)} GiB · `
  + `gzip ${toMiB(P.cron.gzip).toFixed(1)} MiB = ${toGiB(P.cron.gzip).toFixed(3)} GiB${lb(P.cron.lowerBound)}`);
for (const [g, v] of P.pages) console.log(`PAGE ${g} per view: plain ${fmtBytes(v.plain)} · gzip ${fmtBytes(v.gzip)}${lb(v.lowerBound)}`);

if (JSON_OUT) {
  writeFileSync(JSON_OUT, `${JSON.stringify({ target: banner.replace(/ · links → .*/, ''), at: new Date().toISOString(),
    downloadsPerDay: DOWNLOADS, runsPerDay: RUNS, calDownloadsPerDay: CAL_DOWNLOADS, only: ONLY || null, results: P.rows, cron: P.cron,
    pages: Object.fromEntries(P.pages), lowerBound: P.lowerBound }, null, 2)}\n`);
  console.log(`wrote ${JSON_OUT}`);
}
process.exit(P.lowerBound ? 1 : 0);
