// core/shapes/unsupported.js — a routing VERDICT, not a pipeline: a board that fits no honest model (D12, 5.5).
// Compute answers a typed 422 and writes nothing. Two cases, decided after survival:
//   • a MIXED board (some-but-not-all $-legs, e.g. one stray "hit $1m" leg in a categorical event): routing it to
//     survival throws on the first unparseable leg, and routing it to categorical would DE-VIG non-exclusive
//     outcomes into a fabricated PMF. Honest-and-blank beats confident-and-wrong.
//   • an all-$ board that is not a survivalLadder (repeated or conjoined thresholds, ranges, mixed wording) AND
//     whose legs do not differ only by date (a date-only all-$ board is a time ladder: deadline_cdf when proven,
//     else categorical, shown raw — the categorical entry below takes it).
import { SURVIVAL_PARSE_RE } from '../market-config.js';
import { dateOnlyLadder } from '../fetch.js';
import { allDollar } from './survival.js';

export const unsupported = Object.freeze({
  kind: 'unsupported',
  route: 'text',
  // survival is checked first, so an all-$ board reaching here is already not a survivalLadder
  matches: ({ questions }) => questions.some((qn) => SURVIVAL_PARSE_RE.test(qn))
    && !(allDollar(questions) && dateOnlyLadder(questions)),
  stampsDerivedKind: false,
  headline: null, // never stored
  // No lifecycle-status fetcher and no meta: probeLifecycle falls back to the survival fetcher (unchanged).
  statusConfig: null,
  fetchStatus: null,
  fetchMeta: null,
});
