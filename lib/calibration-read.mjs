// lib/calibration-read.mjs — calibration market-page reader (SERVER-ONLY).
//
// The calibration tables have deny-all RLS (0020): the ONLY reader is the service role, so this module must NEVER
// be imported into client code ('server-only' enforces it at build time). Pure helpers: lib/calibration-format.mjs.
// The market page fetches the market's live books at render time: DISPLAY ONLY (labelled with the fetch time,
// never written, witness rule applied: no ask -> "no executable ask", never a number).
import 'server-only';
import { serviceClient } from './db/service.mjs';
import { bandLabel } from './calibration-format.mjs';
import { createPoller } from './ingest/poller.mjs';
import { normalizeAsks } from '../core/edges/book.js';
import { categoryOfTags, ratingConfigOf } from '../core/calibration/category.js';
import { bandOf, horizonOfDays } from '../core/calibration/stats.js';
import { binKey } from '../core/calibration/bins.js';
import { isYesNoExact } from '../core/calibration/sample.js';
import { signalId } from '../core/calibration/signal.js';
import { safeError } from './safe-error.mjs';
import { HISTORY_LIMIT } from './edge-format.mjs';
import { isMissingGraceColumn } from './signal-log-store.mjs';

const db = () => serviceClient('calibration-read'); // the one service-role client (lib/db/service.mjs)
const fail = (what, error) => { throw new Error(`calibration-read ${what}: ${error.message}`); };

async function binsMeta(withBins = false) {
  const cols = withBins ? 'version,built_at,market_count,sample_count,watermark,config,bins' : 'version,built_at,market_count,sample_count,watermark,config';
  const { data, error } = await db().from('calibration_bins').select(cols).order('built_at', { ascending: false }).limit(1);
  if (error) fail('bins', error);
  const r = data?.[0];
  if (!r) return null;
  return {
    version: r.version, builtAt: r.built_at, marketCount: r.market_count, sampleCount: r.sample_count,
    watermark: r.watermark, splitDate: r.config?.splitDate ?? null, config: r.config ?? null, bins: withBins ? new Map((r.bins ?? []).map((b) => [b.key, b])) : undefined,
  };
}

const parseList = (v) => { if (Array.isArray(v)) return v; try { const x = JSON.parse(v); return Array.isArray(x) ? x : null; } catch { return null; } };

/** Any open Yes/No market, on the list or not. null only when gamma does not know the market (-> 404). */
export async function readCalibrationMarket(marketId, nowMs = Date.now()) {
  const poller = createPoller({ userAgent: 'prediction-index/1.0 (calibration-page)' });
  const ctx = await poller.getMarketContext(marketId);
  if (!ctx) return null;
  const m = ctx.market;
  const { category } = categoryOfTags(ctx.tags);
  const meta = await binsMeta(true);
  const yesNo = isYesNoExact(m.outcomes);
  const endMs = Date.parse(m.endDate ?? '');
  const daysToEnd = Number.isFinite(endMs) ? (endMs - nowMs) / 86_400_000 : null;
  const horizon = daysToEnd == null ? null : horizonOfDays(daysToEnd);
  const tokens = parseList(m.clobTokenIds);

  let books = new Map(), booksAt = null, booksError = null;
  if (yesNo && tokens?.length === 2 && m.closed !== true) {
    try {
      books = await poller.getBooks(tokens.map(String));
      booksAt = new Date().toISOString();
    } catch (e) {
      // never the raw CLOB / network text on the page: log it under a ref, show the ref (booksError = that ref)
      booksError = safeError(e, `calibration books ${m.id ?? ''}`).ref;
    }
  }
  const ratingCfg = ratingConfigOf(meta?.config);
  const sides = ['YES', 'NO'].map((side, i) => {
    const ladder = tokens ? normalizeAsks(books.get(String(tokens[i]))) : null;
    const ask = ladder ? ladder[0].price : null;
    const impliedYes = ask == null ? null : side === 'YES' ? ask : Math.round((1 - ask) * 1e6) / 1e6; // same rounding as signal.js
    // the band of the latest bins' OWN bands (v1 bins: 12 bands; calibration v2: 20)
    const band = impliedYes == null ? null : bandOf(impliedYes, ratingCfg);
    const key = band == null || !horizon ? null : binKey(category, band, horizon);
    return { side, ask, band, bandLabel: band == null ? null : bandLabel(band, ratingCfg.bands), binKey: key, bin: key && meta?.bins ? meta.bins.get(key) ?? null : null };
  });

  // PR 5.6: the stored bins of this market's category and horizon (every band), for the reliability diagram
  const curve = !horizon || !meta?.bins ? [] : [...meta.bins.values()]
    .filter((b) => b.category === category && b.horizon === horizon)
    .map((b) => ({ band: Number(b.band), status: b.status, n: b.n ?? 0, rate: b.rate ?? null, lo: b.lo ?? null, hi: b.hi ?? null, meanPrice: b.meanPrice ?? null }))
    .sort((a, b) => a.band - b.band);

  const ids = [signalId(marketId, 'YES'), signalId(marketId, 'NO')];
  let cur = await db().from('calibration_current').select('id, signal, updated_at, absent_scans').in('id', ids);
  if (cur.error && isMissingGraceColumn(cur.error)) {
    console.error(`READ FALLBACK: calibration_current.absent_scans missing (${cur.error.code}) — apply migration 0028`);
    cur = await db().from('calibration_current').select('id, signal, updated_at').in('id', ids);
  }
  if (cur.error) fail('current', cur.error);
  const ev = await db().from('calibration_events').select('seq, signal_id, kind, reason, at, books_sha256')
    .in('signal_id', ids).order('seq', { ascending: false }).limit(HISTORY_LIMIT + 1);
  if (ev.error) fail('events', ev.error);
  const evRows = ev.data ?? [];

  return {
    market: { id: String(m.id), question: m.question ?? null, endDate: m.endDate ?? null, closed: m.closed === true, volume: Number(m.volumeNum ?? NaN), slug: m.slug ?? null },
    eventSlug: m.events?.[0]?.slug ?? null, eventTitle: m.events?.[0]?.title ?? null,
    eventId: ctx.eventId, tags: ctx.tags, category, yesNo, daysToEnd, horizon, sides, booksAt, booksError,
    binsMeta: meta && { version: meta.version, marketCount: meta.marketCount, splitDate: meta.splitDate, builtAt: meta.builtAt },
    curve, bands: Array.isArray(ratingCfg.bands) ? ratingCfg.bands : null,
    // a signal missing from the last scan(s) (close grace R2) is shown untradable, "missing at last scan"
    current: (cur.data ?? []).map((r) => (Number(r.absent_scans) > 0 ? { ...r.signal, tradable: false, missingAtLastScan: Number(r.absent_scans) } : r.signal)),
    events: evRows.slice(0, HISTORY_LIMIT), olderOmitted: evRows.length > HISTORY_LIMIT,
  };
}
