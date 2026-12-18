// core/shapes/survival.js — nested "above $X" legs that ARE a P(>X) curve. 1.17.0 (PR 1.8): every leg carries a
// `$` AND the legs form one survivalLadder (one template, strictly distinct parseMoney thresholds, no conjunction,
// no spaced suffix). An all-$ board that is not one falls to `unsupported` or, when its legs differ only by date,
// to `categorical` (see those entries).
import { SURVIVAL_PARSE_RE } from '../market-config.js';
import { PINNED_CONFIGS } from '../markets/manifest.mjs';
import { survivalLadder, fetchEventStatus, fetchMarketMeta } from '../fetch.js';

/** A pinned MarketConfig whose event_slug matches, or null (→ generic defaults).
 *  structuredClone hands out a fresh mutable copy per call (preserving the old
 *  JSON.parse(readFileSync) semantics) so a caller can't mutate the shared manifest. */
export function pinnedConfigFor(eventSlug) {
  const match = PINNED_CONFIGS.find((c) => c.event_slug === eventSlug);
  return match ? structuredClone(match) : null;
}

/** The survival-ladder bootstrap config for fetchEventStatus / fetchMarketMeta: a pinned market keeps its own
 *  parse_pattern (frozen hash, D2); every other ladder reads absolute dollars (parser 'money', 1.17.0). */
export function survivalBootstrap(eventSlug) {
  const pinned = pinnedConfigFor(eventSlug);
  if (pinned) return pinned;
  return {
    event_slug: eventSlug,
    threshold: { parser: 'money', unit_prefix: '$', unit_suffix: '' },
    narrative: { unit_prefix: '$', unit_suffix: '' },
  };
}

/** Every leg carries a `$` threshold (the survival separator: 21/21 live + 5/5 stored genuine ladders). */
export const allDollar = (questions) => questions.every((qn) => SURVIVAL_PARSE_RE.test(qn));

export const survival = Object.freeze({
  kind: 'survival',
  route: 'text',
  matches: ({ questions }) => allDollar(questions) && survivalLadder(questions),
  stampsDerivedKind: false, // derived.market_shape (or nothing: the legacy default) carries it
  /** History / rail headline: the implied median in the ladder's own unit. */
  headline: 'median',
  /** Lifecycle probe / backfill config: the pinned config, else the generic money parser. */
  statusConfig: (slug) => survivalBootstrap(slug),
  fetchStatus: (config) => fetchEventStatus(config),
  fetchMeta: (config) => fetchMarketMeta(config),
});
