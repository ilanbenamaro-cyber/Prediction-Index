// core/calibration/candidates.js — which open markets get their books fetched for a calibration check. Pure.
// Gamma's bestAsk/bestBid only CHOOSE books; they never appear in a signal (signals come from real books in the
// minute scan, core/calibration/signal.js). Eligibility mirrors the signal's (C5, C6, Yes/No, known fee, live bin,
// direction guard, price-gap guard).
// UMA state (PR 6.4, core/edges/resolution.js): a market whose resolution is DISPUTED is never a candidate (no
// signal); its id is listed in `disputed` (only markets that are otherwise eligible: tokens, horizon, known fee) so the
// scan closes an open signal on it with reason resolution_disputed. A PROPOSED market stays a candidate carrying
// resolution 'proposed' (a neutral chip on the signal).
import { bandOf } from './stats.js';
import { binKey } from './bins.js';
import { openHorizon, sideAgreesWithBin, nearBinMean, worstBoundEdge } from './signal.js';
import { categoryOfTags } from './category.js';
import { resolutionOf } from '../edges/resolution.js';
import CONFIG from './config.json' with { type: 'json' };

const quote = (v) => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 && n < 1 ? n : null;
};

function tokensOf(m) {
  const t = Array.isArray(m?.clobTokenIds) ? m.clobTokenIds : null;
  return t && t.length === 2 && t[0] != null && t[1] != null ? [String(t[0]), String(t[1])] : null;
}

/**
 * @param {object[]} events UniverseEvent[] (lib/ingest/poller.mjs listUniverse)
 * @param {Record<string, {rate:number, lo:number, hi:number}>} liveBins
 * @param {{now:number, feeFnOfMarket:(m:object)=>Function|null, feeIndexOf:(m:object)=>number|null}} opts
 * @param {object} cfg the rating config of the bins version (ratingConfigOf(bins.config)): its bands and gap rule
 * @returns {{candidates: object[], dropped: number, considered: number, disputed: string[]}}
 */
export function findCandidates(events, liveBins, { now, feeFnOfMarket, feeIndexOf }, cfg = CONFIG) {
  const scored = [];
  const disputed = [];
  let considered = 0;
  for (const ev of events ?? []) {
    const { category } = categoryOfTags(ev.tags, cfg);
    for (const m of ev.markets ?? []) {
      const tokens = tokensOf(m);
      if (!tokens) continue;
      const resolution = resolutionOf(m);
      const cand = {
        marketId: String(m.id), eventId: ev.id == null ? null : String(ev.id), question: m.question ?? null,
        endDate: m.endDate ?? null, category, volume: Number(m.volumeNum), outcomes: m.outcomes,
        yesToken: tokens[0], noToken: tokens[1], fee: feeIndexOf(m),
        ...(m.slug ? { slug: String(m.slug) } : {}), // display only (Polymarket link)
        ...(ev.slug ? { eventSlug: String(ev.slug) } : {}),
        ...(ev.title ? { eventTitle: String(ev.title) } : {}),
        ...(resolution === 'proposed' ? { resolution } : {}), // PR 6.4: neutral chip on the signal
      };
      const horizon = openHorizon(cand, now, cfg);
      if (!horizon) continue;
      const feeFn = feeFnOfMarket(m);
      if (typeof feeFn !== 'function' || cand.fee == null) continue; // unknown fee -> never a signal
      if (resolution === 'disputed') { disputed.push(cand.marketId); continue; } // PR 6.4: never a signal
      considered++;
      let best = -Infinity;
      const ask = quote(m.bestAsk);
      if (ask !== null) {
        const band = bandOf(ask, cfg);
        const bin = liveBins[binKey(category, band, horizon)];
        if (bin && sideAgreesWithBin('YES', bin) && nearBinMean(ask, bin, cfg, band)) best = Math.max(best, worstBoundEdge(bin.lo, ask, feeFn));
      }
      const bid = quote(m.bestBid);
      if (bid !== null) {
        const noAsk = 1 - bid; // the NO ask implied by the YES bid (so the bid is the NO side's implied YES)
        const band = bandOf(bid, cfg);
        const bin = liveBins[binKey(category, band, horizon)];
        if (bin && sideAgreesWithBin('NO', bin) && nearBinMean(bid, bin, cfg, band)) best = Math.max(best, worstBoundEdge(1 - bin.hi, noAsk, feeFn));
      }
      if (best > -cfg.prefilterMargin) scored.push({ cand, best });
    }
  }
  scored.sort((a, b) => b.best - a.best || (a.cand.marketId < b.cand.marketId ? -1 : 1));
  const kept = scored.slice(0, cfg.maxCandidates).map((s) => s.cand);
  return { candidates: kept, dropped: scored.length - kept.length, considered, disputed: [...new Set(disputed)].sort() };
}
