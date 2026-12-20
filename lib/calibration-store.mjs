// lib/calibration-store.mjs — calibration storage (SERVER-ONLY, service-role key; migration 0020).
// Never import into client code. Samples/ledger writes are chunked (a multi-MB request gets a 520, gotcha 15);
// reads are paged with a stable order (PostgREST 1,000-row cap) or bounded `.in()` chunks.
import { serviceClient, MISSING_FUNCTION_CODES } from './db/service.mjs';
import { makeSignalLogStore } from './signal-log-store.mjs';

const db = () => serviceClient('calibration-store'); // the one service-role client (lib/db/service.mjs)

const fail = (what, error) => { throw new Error(`calibration-store ${what}: ${error.message}`); };
const chunks = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};
export const WRITE_CHUNK = 500;
const IN_CHUNK = 200;

export const sampleRow = (s) => ({
  market_id: s.marketId, horizon: s.horizon, event_id: s.eventId, category: s.category, band: s.band,
  price: s.price, price_t: s.priceT, outcome: s.outcome, closed_at: s.closedAt, end_date: s.endDate,
  anchor_date: s.anchorDate, split: s.split, volume: s.volume, series_sha256: s.seriesSha256,
  series_first_t: s.seriesFirstT, series_last_t: s.seriesLastT,
});

export const sampleFromRow = (r) => ({
  marketId: r.market_id, horizon: r.horizon, eventId: r.event_id, category: r.category, band: Number(r.band),
  price: Number(r.price), priceT: Number(r.price_t), outcome: Number(r.outcome), closedAt: r.closed_at,
  endDate: r.end_date, anchorDate: r.anchor_date, split: r.split, volume: Number(r.volume),
  seriesSha256: r.series_sha256, seriesFirstT: r.series_first_t == null ? null : Number(r.series_first_t),
  seriesLastT: r.series_last_t == null ? null : Number(r.series_last_t),
});

/** Upsert samples on (market_id, horizon), in chunks. */
export async function upsertSamples(samples, client = db()) {
  for (const part of chunks(samples.map(sampleRow), WRITE_CHUNK)) {
    const { error } = await client.from('calibration_samples').upsert(part, { onConflict: 'market_id,horizon' });
    if (error) fail('upsertSamples', error);
  }
}

/** Ledger rows { market_id, event_id, tags, category, closed_at, n_samples, no_sample_reason, series_sha256 }. Call AFTER the samples landed. */
export async function recordMarkets(rows, client = db()) {
  for (const part of chunks(rows, WRITE_CHUNK)) {
    const { error } = await client.from('calibration_markets').upsert(part, { onConflict: 'market_id' });
    if (error) fail('recordMarkets', error);
  }
}

/** The ids with NO ledger row yet (bounded `.in()` chunks — never one unbounded read of the ledger). */
export async function filterUnprocessed(marketIds, client = db()) {
  const seen = new Set();
  for (const part of chunks([...new Set(marketIds.map(String))], IN_CHUNK)) {
    const { data, error } = await client.from('calibration_markets').select('market_id').in('market_id', part);
    if (error) fail('filterUnprocessed', error);
    for (const r of data) seen.add(String(r.market_id));
  }
  return [...new Set(marketIds.map(String))].filter((id) => !seen.has(id));
}

/** Integer aggregates from the SQL RPC (<= 432 rows). */
export async function readAggregates(client = db()) {
  const { data, error } = await client.rpc('calibration_aggregates');
  if (error) fail('readAggregates', error);
  return (data ?? []).map((r) => ({
    category: r.category, band: Number(r.band), horizon: r.horizon, split: r.split,
    n: Number(r.n), k: Number(r.k), sumPriceMicros: Number(r.sum_price_micros),
  }));
}

/**
 * Calibration v2 aggregates from the 0032 RPC calibration_aggregates_v2(p_bands) (<= 1,080 rows: 360 bins × train |
 * test | all): tails excluded and bands taken from the sample price in SQL, plus the anchor-date cluster sums.
 * Returns null — after a LOUD log (D20) — only when the RPC does not exist (0032 not applied: the caller keeps v1);
 * any other error throws.
 * @returns {Promise<null | {category, band, horizon, split, n, k, sumPriceMicros, clusters, sumM2, sumK2, sumMK}[]>}
 */
export const AGG_V2_PAGE = 1000; // PostgREST max-rows caps an RPC's set too (gotcha 13): measured 1,000 of ~1,080 on dev
export async function readAggregatesV2(bands, client = db(), log = console.error) {
  const data = [];
  for (let from = 0; ; from += AGG_V2_PAGE) {
    // stable order (the RPC's group key) so the pages neither overlap nor skip
    const { data: page, error } = await client.rpc('calibration_aggregates_v2', { p_bands: bands })
      .order('category').order('band').order('horizon').order('split').range(from, from + AGG_V2_PAGE - 1);
    if (error) {
      if (!RPC_MISSING_CODES.includes(error.code)) fail('readAggregatesV2', error);
      log(`[calibration-store] CALIBRATION V2 RPC MISSING (${error.code}: ${error.message}): apply migration 0032; the caller keeps calibration v1`);
      return null;
    }
    data.push(...(page ?? []));
    if ((page ?? []).length < AGG_V2_PAGE) break;
  }
  const keys = new Set(data.map((r) => `${r.category}|${r.band}|${r.horizon}|${r.split}`));
  if (keys.size !== data.length) throw new Error(`calibration-store readAggregatesV2: ${data.length - keys.size} duplicate row(s) across pages`);
  return data.map((r) => ({
    category: r.category, band: Number(r.band), horizon: r.horizon, split: r.split,
    n: Number(r.n), k: Number(r.k), sumPriceMicros: Number(r.sum_price_micros),
    clusters: Number(r.clusters), sumM2: Number(r.sum_m2), sumK2: Number(r.sum_k2), sumMK: Number(r.sum_mk),
  }));
}

/**
 * Insert one v2 build's flip rows into calibration_bin_flips (0032, insert-only). Idempotent per (bins_version,
 * bin_key): a retried build re-inserts nothing (ON CONFLICT DO NOTHING needs only INSERT). Re-read to confirm every
 * row is stored (an ignoreDuplicates upsert can no-op silently, gotcha 7).
 * @param {{binKey, oldStatus, newStatus, reason}[]} flips
 */
export async function writeBinFlips(flips, { binsVersion, builtAt }, client = db()) {
  if (!flips.length) return { written: 0 };
  const rows = flips.map((f) => ({
    bin_key: f.binKey, old_status: f.oldStatus, new_status: f.newStatus, reason: f.reason, bins_version: binsVersion, built_at: builtAt,
  }));
  for (const part of chunks(rows, WRITE_CHUNK)) {
    const { error } = await client.from('calibration_bin_flips').upsert(part, { onConflict: 'bins_version,bin_key', ignoreDuplicates: true });
    if (error) fail('writeBinFlips', error);
  }
  const back = await readBinFlips(binsVersion, client);
  const have = new Set(back.map((r) => r.bin_key));
  const missing = rows.filter((r) => !have.has(r.bin_key)).map((r) => r.bin_key);
  if (missing.length) throw new Error(`calibration-store writeBinFlips: ${missing.length} flip(s) not stored for ${binsVersion}: ${missing.slice(0, 5).join(', ')}`);
  return { written: rows.length };
}

/** Flip rows of one bins version (<= 360). */
export async function readBinFlips(binsVersion, client = db()) {
  const { data, error } = await client.from('calibration_bin_flips')
    .select('id, bin_key, old_status, new_status, reason, bins_version, built_at').eq('bins_version', binsVersion).order('bin_key');
  if (error) fail('readBinFlips', error);
  return data ?? [];
}

async function exactCount(client, table, build = (q) => q) {
  const { count, error } = await build(client.from(table).select('*', { count: 'exact', head: true }));
  if (error) fail(`count ${table}`, error);
  return count ?? 0;
}
export const countSamples = (client = db()) => exactCount(client, 'calibration_samples');
export const countMarketsWithSamples = (client = db()) => exactCount(client, 'calibration_markets', (q) => q.gt('n_samples', 0));

// PostgREST "function not found" (PGRST202) / Postgres "undefined function" (42883): migration 0023 is not applied
// on this database yet. Only these fall back; any other RPC error is a real failure and throws.
export const RPC_MISSING_CODES = MISSING_FUNCTION_CODES;

/** Both refresh counts in ONE round trip via the 0023 RPC calibration_counts(). Falls back to the two exact-count
 *  reads (and logs LOUDLY, D20) only when the RPC does not exist, so the code can deploy before the migration.
 *  @returns {Promise<{samples: number, marketsWithSamples: number, source: 'rpc' | 'exact_count_fallback'}>} */
export async function readCalibrationCounts(client = db(), log = console.error) {
  const { data, error } = await client.rpc('calibration_counts');
  if (error) {
    if (!RPC_MISSING_CODES.includes(error.code)) fail('calibration_counts', error);
    log(`[calibration-store] CALIBRATION_COUNTS RPC MISSING (${error.code}: ${error.message}): FALLING BACK to exact counts; apply migration 0023`);
    const [samples, marketsWithSamples] = await Promise.all([countSamples(client), countMarketsWithSamples(client)]);
    return { samples, marketsWithSamples, source: 'exact_count_fallback' };
  }
  const r = Array.isArray(data) ? data[0] : data;
  const samples = Number(r?.samples), marketsWithSamples = Number(r?.markets_with_samples);
  if (!r || !Number.isInteger(samples) || !Number.isInteger(marketsWithSamples)) {
    throw new Error(`calibration-store calibration_counts: unexpected reply ${JSON.stringify(data)}`);
  }
  return { samples, marketsWithSamples, source: 'rpc' };
}

/** Upsert one bins version (refreshes built_at), then confirm it reads back as the latest. */
export async function writeBins({ version, bins, sampleCount, marketCount, watermark, config, builtAt = new Date().toISOString() }, client = db()) {
  const { error } = await client.from('calibration_bins').upsert({
    version, built_at: builtAt, sample_count: sampleCount, market_count: marketCount, watermark: watermark ?? null, config, bins,
  }, { onConflict: 'version' });
  if (error) fail('writeBins', error);
  const back = await client.from('calibration_bins').select('version').order('built_at', { ascending: false }).limit(1);
  if (back.error) fail('writeBins confirm', back.error);
  if (back.data?.[0]?.version !== version) {
    throw new Error(`calibration-store writeBins: latest bins read back as ${back.data?.[0]?.version ?? 'nothing'}, expected ${version}`);
  }
  return { builtAt };
}

const binsRecord = (r) => r && ({
  version: r.version, builtAt: r.built_at, watermark: r.watermark, sampleCount: r.sample_count,
  marketCount: r.market_count, config: r.config, bins: new Map((r.bins ?? []).map((b) => [b.key, b])),
});

// Named columns, never `*`: a new column must not silently ride along on every universe run. BINS_HEAD_COLS is for
// callers that only need the latest version / watermark (bins is ~100 KiB).
export const BINS_FULL_COLS = 'version, watermark, built_at, sample_count, market_count, config, bins';
export const BINS_HEAD_COLS = 'version, watermark';

/** @returns {Promise<null | {version, builtAt, watermark, sampleCount, marketCount, config, bins: Map<string, object>}>} */
export async function readLatestBins(client = db()) {
  const { data, error } = await client.from('calibration_bins').select(BINS_FULL_COLS).order('built_at', { ascending: false }).limit(1);
  if (error) fail('readLatestBins', error);
  return binsRecord(data?.[0] ?? null);
}

/** Latest bins' version + watermark only (no bins payload). @returns {Promise<null | {version: string, watermark: string|null}>} */
export async function readLatestBinsHead(client = db()) {
  const { data, error } = await client.from('calibration_bins').select(BINS_HEAD_COLS).order('built_at', { ascending: false }).limit(1);
  if (error) fail('readLatestBinsHead', error);
  const r = data?.[0];
  return r ? { version: r.version, watermark: r.watermark } : null;
}

/** The bins row built just before the latest (by built_at): the prior a v2 build's status plan was made from. */
export async function readPreviousBins(client = db()) {
  const { data, error } = await client.from('calibration_bins').select(BINS_FULL_COLS).order('built_at', { ascending: false }).range(1, 1);
  if (error) fail('readPreviousBins', error);
  return binsRecord(data?.[0] ?? null);
}

export async function readBins(version, client = db()) {
  const { data, error } = await client.from('calibration_bins').select(BINS_FULL_COLS).eq('version', version).limit(1);
  if (error) fail('readBins', error);
  return binsRecord(data?.[0] ?? null);
}

// ── live signal log: the same writer as edges (lib/signal-log-store.mjs) ────────────────────────────────────
const calLog = (client) => makeSignalLogStore({
  client, current: 'calibration_current', events: 'calibration_events', anchors: 'calibration_anchors',
  idCol: 'signal_id', payloadCol: 'signal', loggedCol: 'logged_signal', label: 'calibration-store', rpcKind: 'calibration',
  anchorRow: (s) => ({ per_share_cost: s.perShareCost, shares: s.shares, bins_version: s.binsVersion }),
  eventExtra: (kind, s, ctx) => (kind === 'closed' ? { reason: ctx.closeReasons?.get(s.id) ?? null } : {}),
});

/** @returns {Promise<Map<string, {logged: object, firstSeenAt: string}>>} same entry shape as edges, so diffEdges works */
export async function readCalCurrent(client = db()) {
  return calLog(client).readCurrent();
}

/** @param {{next: Map<string, object>, diff: object, prev?: Map<string, any>, closeReasons?: Map<string, string>}} args */
export async function writeCalScan(args, client = db()) {
  return calLog(client).writeScan(args);
}
