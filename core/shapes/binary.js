// core/shapes/binary.js — one Yes/No leg. Routed before every multi-leg shape (a 1-leg event can never prove a
// ladder, and no multi-leg text rule is consulted for it). Registry entry: see core/shapes/index.js.
import { fetchBinaryStatus, fetchBinaryMeta } from '../fetch.js';

export const binary = Object.freeze({
  kind: 'binary',
  route: 'text',
  /** Single leg only: ladderShapeFromMarkets (multi-leg text router) skips this entry. */
  singleLeg: true,
  matches: ({ markets }) => markets.length === 1,
  /** derived.kind on the stored record names this shape (history fineKind reads it back). */
  stampsDerivedKind: true,
  /** History / rail headline: the YES probability (0..1). */
  headline: 'probability',
  statusConfig: (slug) => ({ event_slug: slug }),
  fetchStatus: (config) => fetchBinaryStatus(config),
  fetchMeta: (config) => fetchBinaryMeta(config),
});
