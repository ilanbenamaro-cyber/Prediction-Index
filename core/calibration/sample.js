// core/calibration/sample.js — one resolved market + its daily price history -> at most one sample per horizon.
// Pure, no I/O. Never fabricates (D5/D16): a missing anchor-day price is no sample, never interpolated.
// No look-ahead (design §4.2): a sample exists only if its anchor UTC date is strictly before the closed UTC date.
import { createHash } from 'node:crypto';
import { canonicalJson } from '../edges/detect.js';
import { bandOf } from './stats.js';
import CONFIG from './config.json' with { type: 'json' };
import CONFIG_V1 from './config-v1.json' with { type: 'json' };

const DAY_MS = 86_400_000;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function parseList(v) {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string') return null;
  try {
    const x = JSON.parse(v);
    return Array.isArray(x) ? x : null;
  } catch {
    return null;
  }
}

/** The ONE Yes/No predicate, shared by history and live: exactly ["Yes","No"], case- and order-sensitive. */
export function isYesNoExact(outcomes) {
  const o = parseList(outcomes);
  return !!o && o.length === 2 && o[0] === 'Yes' && o[1] === 'No';
}

/** gamma market closedTime ("2025-03-03 18:30:50+00", with or without micros) or ISO -> ms, else NaN. */
export function parseGammaTime(s) {
  if (typeof s !== 'string' || !s) return NaN;
  let t = s.trim().replace(' ', 'T');
  if (/[+-]\d\d$/.test(t)) t += ':00';
  return Date.parse(t);
}

const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/** 1 / 0 for a clean resolution, else null. */
export function outcomeOf(market) {
  const op = parseList(market?.outcomePrices);
  if (!op || op.length !== 2) return null;
  const s = op.map(String);
  if (s[0] === '1' && s[1] === '0') return 1;
  if (s[0] === '0' && s[1] === '1') return 0;
  return null;
}

/** null when eligible, else the first failing reason (fixed order). */
export function eligibility(market, cfg = CONFIG) {
  if (!isYesNoExact(market?.outcomes)) return 'not_yes_no';
  if (outcomeOf(market) === null) return 'not_clean_outcome';
  const closed = parseGammaTime(market.closedTime);
  if (!Number.isFinite(closed)) return 'no_closed_time';
  if (closed < Date.parse(cfg.startDate)) return 'before_start';
  if (!(Number(market.volumeNum) >= cfg.historyMinVolume)) return 'low_volume';
  const toks = parseList(market.clobTokenIds);
  if (!toks || toks.length !== 2 || !toks[0]) return 'no_tokens';
  if (!Number.isFinite(Date.parse(market.endDate))) return 'no_end_date';
  return null;
}

/** Earliest valid point stamped on a UTC date (the ~00:00 tick), or null. */
function pointOn(history, date) {
  let best = null;
  for (const pt of history) {
    if (!pt || typeof pt.t !== 'number' || !Number.isFinite(pt.t)) continue;
    if (typeof pt.p !== 'number' || !Number.isFinite(pt.p) || pt.p < 0 || pt.p > 1) continue;
    if (utcDate(pt.t * 1000) !== date) continue;
    if (!best || pt.t < best.t) best = pt;
  }
  return best;
}

/**
 * @param {object} market gamma market (closed)
 * @param {{t:number,p:number}[]} history prices-history of the YES token, exactly as received
 * @param {{category?:string, eventId?:string|null}} [opts] category is required by callers; the {} default only keeps the destructure safe
 * @returns {{samples: object[], excluded: string|null}}
 */
export function sampleMarket(market, history, { category, eventId = null } = {}, cfg = CONFIG) {
  const why = eligibility(market, cfg);
  if (why) return { samples: [], excluded: why };
  if (!Array.isArray(history) || history.length === 0) return { samples: [], excluded: 'no_history' };

  const closedMs = parseGammaTime(market.closedTime);
  const endMs = Date.parse(market.endDate);
  const closedDate = utcDate(closedMs);
  const outcome = outcomeOf(market);
  const split = closedMs < Date.parse(cfg.splitDate) ? 'train' : 'test';
  const ts = history.map((p) => p?.t).filter((t) => typeof t === 'number' && Number.isFinite(t));
  const base = {
    marketId: String(market.id),
    eventId: eventId == null ? null : String(eventId),
    category,
    outcome,
    closedAt: new Date(closedMs).toISOString(),
    endDate: new Date(endMs).toISOString(),
    split,
    volume: Number(market.volumeNum),
    seriesSha256: sha256(canonicalJson(history)),
    seriesFirstT: ts.length ? Math.min(...ts) : null,
    seriesLastT: ts.length ? Math.max(...ts) : null,
  };

  const samples = [];
  for (const h of cfg.horizons) {
    const anchorDate = utcDate(endMs - h.anchorDays * DAY_MS);
    if (!(anchorDate < closedDate)) continue; // no look-ahead
    const pt = pointOn(history, anchorDate);
    if (!pt) continue;
    // `band` is the STORED calibration_samples.band column: always the v1 12-band index (CHECK 0..11, untouched by
    // calibration v2, which bands from `price` in SQL — calibration_aggregates_v2).
    samples.push({ ...base, horizon: h.id, band: bandOf(pt.p, CONFIG_V1), price: pt.p, priceT: pt.t, anchorDate });
  }
  return { samples, excluded: samples.length ? null : 'no_anchor_price' };
}
