// core/edges/detect.js — edge detection over a classified structure + order books. Pure, no I/O, no clock.
// Never fabricates: legs without a valid ask ladder are left out / produce no edge.

import { createHash } from 'node:crypto';
import { normalizeAsks, walkBasketTopUp } from './book.js';
import { FEE_MODEL } from './fee-models.js';
import { RESOLUTION_RULE, worstResolution } from './resolution.js';

const r6 = (x) => Math.round(x * 1e6) / 1e6;
const DAY_MS = 86400000;

/** Deterministic JSON: object keys sorted, no whitespace. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function edgeId(family, eventId, legs) {
  const parts = legs.map((l) => `${l.token}:${l.side}`).sort();
  return sha256(`${family}|${eventId}|${parts.join(',')}`).slice(0, 16);
}

function tokenOf(leg, side) {
  return side === 'YES' ? leg.yesToken : leg.noToken;
}

/** Deadline allow-list (notes/2026-12-deadline-allowlist-design-review.md): legs created in one batch differ by
 *  seconds in no fixed order; a later-deadline leg created more than this after the early one can miss an event. */
export const DEADLINE_CREATION_TOLERANCE_MS = 10 * 60_000;

/** A deadline pair (YES on the later-deadline leg, NO on the earlier one) nests only if the board's rules define a
 *  growing window AND both legs were created in one batch (all createdAt/startDate within the tolerance). */
export function deadlinePairVerified(structure, yesLeg, noLeg) {
  if (structure?.rulesWindow !== true) return false;
  const v = [yesLeg?.createdLo, yesLeg?.createdHi, noLeg?.createdLo, noLeg?.createdHi];
  if (!v.every((x) => typeof x === 'number' && Number.isFinite(x))) return false;
  // symmetric: both legs' creation intervals fit in one tolerance span (rules can anchor on the state "at market
  // creation", so a later-deadline leg created EARLIER is not a safe superset either — final review 2026-12-07)
  const span = Math.max(yesLeg.createdHi, noLeg.createdHi) - Math.min(yesLeg.createdLo, noLeg.createdLo);
  return span <= DEADLINE_CREATION_TOLERANCE_MS;
}

/** Candidate baskets: arrays of { leg, side } plus the payout. */
function candidates(structure, hasAsk) {
  const { family, legs } = structure;
  const out = [];
  if (family === 'deadline') {
    for (let i = 0; i < legs.length; i++)
      for (let j = i + 1; j < legs.length; j++)
        out.push({ payout: 1, picks: [{ leg: legs[j], side: 'YES' }, { leg: legs[i], side: 'NO' }],
          deadlineVerified: deadlinePairVerified(structure, legs[j], legs[i]) });
  } else if (family === 'threshold') {
    const below = structure.direction === 'below';
    for (let i = 0; i < legs.length; i++)
      for (let j = i + 1; j < legs.length; j++) {
        const low = legs[i], high = legs[j];
        out.push({ payout: 1, picks: below
          ? [{ leg: high, side: 'YES' }, { leg: low, side: 'NO' }]
          : [{ leg: low, side: 'YES' }, { leg: high, side: 'NO' }] });
      }
  } else if (family === 'exclusive') {
    const picks = legs.filter((l) => hasAsk(l.noToken)).map((leg) => ({ leg, side: 'NO' }));
    if (picks.length >= 2) out.push({ payout: picks.length - 1, picks });
  }
  return out;
}

/** Venue minimum order (shares) for a book: finite number >= 0, else null (missing/invalid → ignored). */
function minOrderOf(book) {
  const raw = book?.min_order_size;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Untradable reasons in precedence order (D28; PR 6.4 inserted `resolution_disputed` after `past_end_date`). Edges
 *  stored without `resolutionRule` were computed under the order without it (lib/verify-edges-checks.mjs replays each
 *  row under its own order). */
export const REASON_ORDER = Object.freeze(['fee_unknown', 'past_end_date', 'resolution_disputed', 'deadline_unverified', 'below_min_order', 'net_not_positive']);

/** Untradable reason, in precedence order; null when tradable (or net simply positive). `netPositive` is the net
 *  under the WORSE of the two fee models (PR 4.2): not positive there maps to `net_not_positive`. */
function reasonOf({ feeUnknown, pastEnd, disputed, family, deadlineVerified, belowMin, netPositive }) {
  if (feeUnknown) return 'fee_unknown';
  if (pastEnd) return 'past_end_date';
  // PR 6.4: a leg whose UMA resolution is disputed may settle late or against its wording: never guaranteed
  if (disputed) return 'resolution_disputed';
  // deadline nesting is unverifiable unless the allow-list verified this pair (rules window + creation order)
  if (family === 'deadline' && deadlineVerified !== true) return 'deadline_unverified';
  if (belowMin) return 'below_min_order';
  return netPositive ? null : 'net_not_positive';
}

/**
 * @param {object} structure
 * @param {Map<string, object>} books
 * @param {{ feeFnOf?: (token: string) => Function|null, now?: number|Date }} [opts] both required (a missing one throws TypeError)
 */
export function detectEdges(structure, books, { feeFnOf, now } = {}) {
  if (!structure || !Array.isArray(structure.legs)) return [];
  if (typeof feeFnOf !== 'function') throw new TypeError('detectEdges: feeFnOf is required');
  if (now === undefined || now === null) throw new TypeError('detectEdges: now is required');
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(nowMs)) throw new TypeError('detectEdges: now must be a Date or ms number');
  const computedAt = new Date(nowMs).toISOString();

  const ladders = new Map();
  const ladderOf = (token) => {
    if (!ladders.has(token)) ladders.set(token, normalizeAsks(books.get(token)));
    return ladders.get(token);
  };
  const hasAsk = (token) => ladderOf(token) !== null;

  const edges = [];
  for (const { payout, picks, deadlineVerified } of candidates(structure, hasAsk)) {
    const tokens = picks.map((p) => tokenOf(p.leg, p.side));
    const ls = tokens.map(ladderOf);
    if (ls.some((l) => l === null)) continue;
    const fns = tokens.map((t) => feeFnOf(t));
    const feeUnknown = fns.some((f) => typeof f !== 'function');
    const feeOfs = fns.map((f) => (typeof f === 'function' ? f : () => 0));
    const walk = walkBasketTopUp(ls, payout, feeOfs); // PR 4.2: top-up sizing, worst of two fee models
    if (!walk || !(walk.gross > 0)) continue;

    const legs = picks.map((p, i) => ({
      marketId: p.leg.marketId, token: tokens[i], side: p.side, question: p.leg.question,
      ...(p.leg.slug ? { slug: p.leg.slug } : {}), // display only; not part of id or books hash
      ...(p.leg.resolution === 'proposed' || p.leg.resolution === 'disputed' ? { resolution: p.leg.resolution } : {}), // PR 6.4
    }));
    const resolution = worstResolution(legs.map((l) => l.resolution));
    const netPerShare = r6(walk.net / walk.shares);
    const ends = picks.map((p) => (p.leg.endDate ? Date.parse(p.leg.endDate) : NaN));
    const daysToResolution = ends.every(Number.isFinite) ? r6((Math.max(...ends) - nowMs) / DAY_MS) : null;
    const annualized = daysToResolution !== null && daysToResolution >= 1
      ? r6((netPerShare / walk.perShareCost) * 365 / daysToResolution) : null;
    const pastEnd = daysToResolution !== null && daysToResolution <= 0;
    const mins = tokens.map((t) => minOrderOf(books.get(t))).filter((x) => x !== null);
    const minOrderShares = mins.length ? Math.max(...mins) : null;
    const belowMin = minOrderShares !== null && walk.shares < minOrderShares;
    const reason = reasonOf({ feeUnknown, pastEnd, disputed: resolution === 'disputed', family: structure.family, deadlineVerified, belowMin, netPositive: walk.net > 0 });
    const tradable = reason === null;
    edges.push({
      id: edgeId(structure.family, structure.eventId, legs),
      family: structure.family,
      eventId: structure.eventId,
      ...(structure.eventSlug ? { eventSlug: structure.eventSlug } : {}),
      ...(structure.eventTitle ? { eventTitle: structure.eventTitle } : {}),
      legs,
      payout,
      maxLevels: walk.maxLevels,
      shares: walk.shares,
      perShareCost: walk.perShareCost,
      gross: walk.gross,
      net: walk.net, // the worse of the two fee models at top-up sizing (PR 4.2)
      netPerShare,
      feeModel: FEE_MODEL, // marks the rule version (PR 4.2); the per-model nets are omitted when a fee is unknown
      ...(feeUnknown ? {} : { netUsdcFee: walk.netUsdcFee, netShareFee: walk.netShareFee }),
      legShares: walk.legShares, // shares to BUY per leg (≥ shares: the top-up for a fee taken in shares)
      annualized,
      daysToResolution,
      minOrderShares,
      tradable,
      reason,
      ...(structure.family === 'deadline' ? { deadlineVerified: deadlineVerified === true } : {}),
      resolutionRule: RESOLUTION_RULE, // marks the 6.4 reason order (like feeModel marks the 4.2 fee rule)
      ...(resolution ? { resolution } : {}), // the worst leg flag (disputed > proposed), omitted when none (D15)
      booksSha256: sha256(canonicalJson(walk.booksTouched)),
      booksUsed: walk.booksTouched,
      computedAt,
    });
  }
  return edges;
}
