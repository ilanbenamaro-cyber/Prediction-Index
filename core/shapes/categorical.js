// core/shapes/categorical.js — the fallback: a multi-leg board with no `$` threshold at all (Fed cuts, next
// Chancellor), or an all-$ board whose legs differ only by date and that did not prove (1.17.0: shown raw, never
// de-vigged as a $ curve). LAST in the registry: it matches whatever no earlier entry took. Every categorical board
// is assessed by the exclusivity guard before any de-vig (D13; core/categorical.js, not this router).
import { fetchCategoricalStatus, fetchCategoricalMeta } from '../fetch.js';

export const categorical = Object.freeze({
  kind: 'categorical',
  route: 'text',
  matches: () => true,
  stampsDerivedKind: true,
  /** History / rail headline: the dominant outcome's probability (the raw longest-horizon one on a guarded board). */
  headline: 'dominant',
  statusConfig: (slug) => ({ event_slug: slug }),
  fetchStatus: (config) => fetchCategoricalStatus(config),
  fetchMeta: (config) => fetchCategoricalMeta(config),
});
