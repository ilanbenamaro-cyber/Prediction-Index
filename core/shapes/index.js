// core/shapes/index.js — THE shape registry (CQ P1-1). One ordered list; ORDER = ROUTING PRECEDENCE. The first
// entry whose test passes names the board's shape. compute, the lifecycle probe, backfill, history, the rail scan
// and search all route (or read per-shape facts) through this list, so a new shape is one file plus one line here.
//
// Precedence (do not reorder without re-running the routing suites — test/shape-registry.test.js pins it):
//   1. deadline_cdf      — a PROVEN deadline ladder (D37), on the whole event; tried before any text rule
//   2. binary            — one leg
//   3. directional_touch — (LOW)/(HIGH) or the reach / dip-to quorum (touch legs carry a `$`)
//   4. bucket_pmf        — the "between" + parse quorum (bucket legs carry a `$`)
//   5. survival          — every leg `$` AND one survivalLadder (1.17.0 / PR 1.8)
//   6. unsupported       — mixed $/non-$, or all-$ that is neither a survival curve nor date-only (D12: typed 422)
//   7. categorical       — everything else (no `$`, or an all-$ date-only ladder that did not prove)
// The categorical exclusivity guard's branch order (D13) lives in core/categorical.js and is untouched here.
import { deadlineCdf } from './deadline-cdf.js';
import { binary } from './binary.js';
import { directionalTouch } from './directional-touch.js';
import { bucketPmf } from './bucket-pmf.js';
import { survival } from './survival.js';
import { unsupported } from './unsupported.js';
import { categorical } from './categorical.js';

// Built on first use, never at module evaluation: core/fetch.js imports this module and every shape module imports
// core/fetch.js back, so whichever module of the cycle loads first, the entries may still be uninitialized here.
let built = null;
function build() {
  if (!built) {
    const list = Object.freeze([deadlineCdf, binary, directionalTouch, bucketPmf, survival, unsupported, categorical]);
    built = { list, kinds: Object.freeze(list.map((s) => s.kind)), byKind: new Map(list.map((s) => [s.kind, s])) };
  }
  return built;
}

/** The registry: every entry, in precedence order. */
export function shapes() {
  return build().list;
}

/** Every registered kind, in precedence order. */
export function shapeKinds() {
  return build().kinds;
}

/** The registry entry for a kind, or null (legacy kinds such as 'threshold_ladder', or unknown). */
export function shapeByKind(kind) {
  return build().byKind.get(kind) ?? null;
}

/**
 * The text-only router over markets[] (no proof): the first text entry that matches.
 *   ladderOnly — skip single-leg entries (binary): the multi-leg ladderShapeFromMarkets contract.
 * Throws on an empty / missing markets array (a gamma event with no markets).
 */
export function routeMarkets(markets, { ladderOnly = false } = {}) {
  if (!Array.isArray(markets) || markets.length === 0) throw new Error('Gamma event contained no markets');
  const ctx = { markets, questions: markets.map((m) => m?.question ?? '') };
  for (const s of shapes()) {
    if (s.route !== 'text' || (ladderOnly && s.singleLeg)) continue;
    if (s.matches(ctx)) return s.kind;
  }
  throw new Error('shape registry: no entry matched (categorical must be the catch-all)');
}

/**
 * Routing from the whole gamma event: { shape, proof? }. Proof-routed entries (deadline_cdf) are tried first with
 * the sticky priorProof; anything else gets exactly routeMarkets(event.markets).
 */
export function routeEvent(event, priorProof = null, now = Date.now()) {
  for (const s of shapes()) {
    if (s.route !== 'proof') continue;
    const proof = s.prove(event, priorProof, now);
    if (proof) return { shape: s.kind, proof };
  }
  return { shape: routeMarkets(event?.markets) };
}

/**
 * Per-kind table builder for lib/ dispatch (compute, minimal-resolved, backfill): returns `table` after asserting
 * it covers every registered kind (fail loud at module load, so a new shape cannot ship half-wired).
 *   except — kinds that deliberately have no handler in that table.
 */
export function coverRegistry(name, table, { except = [] } = {}) {
  const missing = shapeKinds().filter((k) => !except.includes(k) && typeof table[k] !== 'function');
  const extra = Object.keys(table).filter((k) => !shapeByKind(k));
  if (missing.length || extra.length) {
    throw new Error(`${name}: handler table out of step with core/shapes (missing: ${missing.join(',') || '-'}; unknown: ${extra.join(',') || '-'})`);
  }
  return Object.freeze(table);
}
