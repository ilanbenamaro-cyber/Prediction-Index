// core/shapes/deadline-cdf.js — a PROVEN deadline ladder (D37): routed FIRST, before every text-only shape, and only
// on the whole gamma event (the proof reads closed legs, rules and creation times). The proof is routing evidence
// only: it never enters raw_inputs (D2).
import { proveLadder, reproveLadder, liveLegIds } from '../timing/proof.js';
import { fetchCategoricalStatus } from '../fetch.js';

/** Spec: a leg excluded for end_date_mismatch is logged loudly — one warn per excluded leg (the proof stays pure). */
function logEndDateMismatches(event, proof) {
  for (const nc of proof.not_comparable ?? []) {
    if (nc.reason !== 'end_date_mismatch') continue;
    const m = event.markets.find((x) => String(x.id) === String(nc.id));
    console.warn(
      '[timing-leg] end_date_mismatch',
      JSON.stringify({
        ...(event.slug != null ? { slug: event.slug } : { eventId: event.id ?? null }),
        marketId: String(nc.id),
        question: m?.question ?? null,
        endDate: m?.endDate ?? null,
      }),
    );
  }
}

/**
 * The Proof for an event, or null (→ the text-only shapes decide).
 *   priorProof — the Proof stored in the prior record (sticky): re-proven, not proven afresh — except (R13) when
 *                no stored curve leg is live any more and >= 2 live legs trade: then a fresh proof is adopted if one
 *                exists (one `[timing-proof] re-proved` warn), else the stored proof is kept. A cleared re-proof drops
 *                the board to its old route with one loud `[timing-proof] cleared` warn.
 * A proof that throws (a code bug in the safety assertion) is logged loudly and treated as not proven, so one
 * board can never break compute.
 */
export function proveEvent(event, priorProof = null, now = Date.now()) {
  const markets = event?.markets;
  if (!Array.isArray(markets) || markets.length < 2) return null;
  const slug = event.slug ?? null;
  try {
    let proof = null;
    if (priorProof) {
      const r = reproveLadder(event, priorProof, now);
      if (r.proof) {
        proof = r.proof;
        // R13: every live curve leg has closed but a new batch trades → try a fresh proof; keep the stored one if it fails
        const liveIds = liveLegIds(event);
        if (liveIds.size >= 2 && !proof.curve_legs.some((c) => liveIds.has(String(c.id)))) {
          const fresh = proveLadder(event, now);
          if (fresh) {
            console.warn('[timing-proof] re-proved', JSON.stringify({ slug, curve_legs: fresh.curve_legs.map((c) => c.id) }));
            proof = fresh;
          }
        }
      } else console.warn('[timing-proof] cleared', JSON.stringify({ slug, reason: r.cleared }));
    } else {
      proof = proveLadder(event, now);
    }
    if (proof) {
      logEndDateMismatches(event, proof);
      return proof;
    }
  } catch (err) {
    console.error('[timing-proof] error', JSON.stringify({ slug, error: err?.message ?? String(err) }));
  }
  return null;
}

export const deadlineCdf = Object.freeze({
  kind: 'deadline_cdf',
  route: 'proof',
  prove: proveEvent,
  stampsDerivedKind: true,
  /** History / rail headline: the adjusted chance at the LAST curve leg that has one (never a raw price). */
  headline: 'curve',
  // Lifecycle: compute classifies a proven ladder from statusFromLegs(deadlineCdfMetaFromEvent(...).all_legs), and
  // all_legs is every event leg with an order book mapped by categoricalLeg — exactly fetchCategoricalStatus's rows.
  statusConfig: (slug) => ({ event_slug: slug }),
  fetchStatus: (config) => fetchCategoricalStatus(config),
  // No backfill builder of its own: backfill reconstructs a proven ladder's legs as categorical rows (as it did
  // under the old router; deadlineCdfSegment keeps the nested-deadline ones that join the curve series).
  backfillAs: 'categorical',
});
