// core/shapes/bucket-pmf.js — "between $X and $Y" interval buckets (Bitcoin, Anthropic IPO): a PMF, possibly with
// one categorical leg. Checked after touch and before survival (bucket legs also carry a `$`).
import { parseBucketLeg } from '../bucket.js';
import { fetchBucketStatus, fetchBucketMeta } from '../fetch.js';

const BUCKET_RE = /\bbetween\b/i;

export const bucketPmf = Object.freeze({
  kind: 'bucket_pmf',
  route: 'text',
  // bucket needs the same ≥2 quorum as the touch-verb check — one stray "between"
  // leg must not reclassify a whole board — and BOTH witnesses per leg: the "between"
  // wording marker AND a successful structural parse. Keyword alone is not a witness
  // (a categorical board can idly say "between" without meaning a $/% interval); parse
  // alone is a TRAP — parseBucketLeg's single-bound fallback parses ANY leg carrying a
  // money/percent amount ("hit $104" → {lo:104,hi:∞}), so a parse-only quorum would
  // swallow every survival ladder into bucket_pmf (see the widening-control test).
  matches: ({ questions }) => questions.filter((qn) => BUCKET_RE.test(qn) && parseBucketLeg(qn) != null).length >= 2,
  stampsDerivedKind: false, // derived.market_shape carries it (history fineKind)
  /** History / rail headline: the implied median in the ladder's own unit. */
  headline: 'median',
  statusConfig: (slug) => ({ event_slug: slug }),
  fetchStatus: (config) => fetchBucketStatus(config),
  fetchMeta: (config) => fetchBucketMeta(config),
});
