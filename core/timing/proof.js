// core/timing/proof.js — which legs of a gamma event form a proven nested deadline ladder (pure, no I/O).
//
// Consumes the edge screener's audited checks unchanged: classifyEventStructure (text-only structure, rules
// allow-list, live legs only) and deadlinePairVerified (legs created in one batch). The curve legs are the
// LARGEST group whose every pair verifies both ways; legs outside it are listed in not_comparable.
// The Proof is plain JSON: the record stores it (derived.timing.basis) and hands it back as `prior`, so a
// proven board stays proven (sticky) until a live curve leg stops verifying — reproveLadder then says why.
//
// Input contract: `event` is the FULL gamma event (/events?slug=, closed legs included), not the slim universe
// feed. The stored per-leg evidence (deadline, created range) is what later joins are checked against, so a
// closed leg that has dropped out of the event still constrains new legs.
//
//   Proof = { rules_form: 'window'|'by', proven_at: ISO,
//             curve_legs: [{ id: gamma market id, deadline: 'YYYY-MM-DD', created: { lo, hi } }] (deadline order),
//             not_comparable: [{ id, reason: 'created_apart'|'end_date_mismatch'|'unparsed' }] }

import { classifyEventStructure, deadlineRulesForm, deadlineWindowEnd, legCreatedRange } from '../edges/structure.js';
import { deadlinePairVerified, DEADLINE_CREATION_TOLERANCE_MS as TOL } from '../edges/detect.js';
import { parseClobTokenIds } from '../fetch.js';
import { legDeadline } from './legs.js';

const live = (m) => m && m.active !== false && m.closed !== true && m.acceptingOrders !== false;
const liveMarkets = (event) => (Array.isArray(event?.markets) ? event.markets : [])
  .filter((m) => live(m) && parseClobTokenIds(m)?.length === 2);
/** Ids of the event's live, tradeable (2-token) legs — the legs a proof can be checked against today. */
export const liveLegIds = (event) => new Set(liveMarkets(event).map((m) => String(m.id)));
const usable = (s) => s && s.family === 'deadline' && s.rulesWindow === true;
const sub = (event, markets) => ({ id: event.id, negRisk: event.negRisk, markets });
const both = (s, a, b) => deadlinePairVerified(s, a, b) && deadlinePairVerified(s, b, a);
const entry = (id, iso, range) => ({ id, deadline: iso, created: { lo: range.lo, hi: range.hi } });
// A stored creation range as the leg shape deadlinePairVerified reads (missing range → nulls → never verifies).
const storedLeg = (c) => ({ createdLo: c?.created?.lo ?? null, createdHi: c?.created?.hi ?? null });
const WRITTEN_END = /^[A-Za-z]+ \d{1,2}(?:st|nd|rd|th)?,? \d{4}$/;

// classifyEventStructure's own yes/no outcome test (not exported): a curve leg that fails it is silently dropped there.
function yesNo(m) {
  let o = m.outcomes;
  try { if (typeof o === 'string') o = JSON.parse(o); } catch { return false; }
  return Array.isArray(o) && o.length === 2 && String(o[0]).toLowerCase() === 'yes' && String(o[1]).toLowerCase() === 'no';
}

/** The event's ladder proof, or null when no group of >= 2 verified legs exists. */
export function proveLadder(event, now) {
  const s = classifyEventStructure(event);
  if (!usable(s)) return null;
  const byId = new Map(event.markets.map((m) => [String(m.id), m]));
  const form = deadlineRulesForm(byId.get(String(s.legs[0].marketId))?.description);
  if (!form) return null;

  const notComparable = [];
  const cands = [];
  for (const leg of s.legs) {
    const id = String(leg.marketId);
    const dl = legDeadline(leg.question, leg.endDate);
    if (dl.excluded) { notComparable.push({ id, reason: dl.excluded }); continue; }
    cands.push({ id, leg, iso: dl.iso, ms: dl.ms, volume: Number(byId.get(id)?.volumeNum) || 0 });
  }
  cands.sort((a, b) => a.ms - b.ms);

  // Exact search: per anchor (the group's earliest-created leg), every leg whose created range fits within the
  // tolerance from the anchor's start; one maximal group per anchor. Legs without a creation range never verify.
  let best = null;
  for (const anchor of cands) {
    if (!Number.isFinite(anchor.leg.createdLo)) continue;
    const group = cands.filter((c) => Number.isFinite(c.leg.createdLo) && c.leg.createdLo >= anchor.leg.createdLo
      && c.leg.createdHi <= anchor.leg.createdLo + TOL);
    const score = { size: group.length, volume: group.reduce((t, g) => t + g.volume, 0), created: anchor.leg.createdLo };
    if (!best || score.size > best.score.size
      || (score.size === best.score.size && (score.volume > best.score.volume
        || (score.volume === best.score.volume && score.created < best.score.created)))) best = { group, score };
  }
  if (!best || best.group.length < 2) return null;
  // tie the result to the audited check
  for (let i = 0; i < best.group.length; i++) for (let j = i + 1; j < best.group.length; j++) {
    if (!both(s, best.group[i].leg, best.group[j].leg)) throw new Error('proveLadder: chosen group failed deadlinePairVerified');
  }

  const inCurve = new Set(best.group.map((g) => g.id));
  for (const c of cands) if (!inCurve.has(c.id)) notComparable.push({ id: c.id, reason: 'created_apart' });
  return {
    rules_form: form,
    proven_at: new Date(now).toISOString(),
    curve_legs: best.group.map((g) => entry(g.id, g.iso, { lo: g.leg.createdLo, hi: g.leg.createdHi })),
    not_comparable: notComparable,
  };
}

/**
 * Re-check a stored proof against the live event: { proof } (curve kept, new legs joined or listed as
 * not_comparable) or { cleared: reason } when a live curve leg no longer verifies. Only live curve legs are
 * re-checked (rules form and END, deadline, creation range unchanged from the stored evidence, still classified);
 * closed ones stay as proven; a live curve leg with no stored creation range clears (fail closed). A new leg joins
 * only if its creation range verifies (deadlinePairVerified, both ways) with EVERY stored curve leg's range (stored
 * evidence, so closed legs gone from the event still count; a missing range never verifies), its deadline is new, and it
 * verifies both ways against every live curve leg. A leg the classifier cannot read is 'unparsed'; with no live
 * curve leg left there is nothing to verify a new leg against, so it is 'created_apart'.
 */
export function reproveLadder(event, prior, now) {
  const markets = Array.isArray(event?.markets) ? event.markets : [];
  const curve = new Map(prior.curve_legs.map((c) => [c.id, c]));
  const liveAll = liveMarkets(event);
  const liveCurve = liveAll.filter((m) => curve.has(String(m.id)));

  for (const m of liveCurve) {
    const id = String(m.id), stored = curve.get(id);
    if (deadlineRulesForm(m.description) !== prior.rules_form) return { cleared: `leg ${id} rules no longer verify` };
    const dl = legDeadline(m.question, m.endDate);
    if (dl.excluded) return { cleared: `leg ${id} ${dl.excluded}` };
    if (dl.iso !== stored.deadline) return { cleared: `leg ${id} deadline changed ${stored.deadline} -> ${dl.iso}` };
    const end = deadlineWindowEnd(m.description);
    if (WRITTEN_END.test(end ?? '') && legDeadline(`by ${end}`, null).iso !== dl.iso) return { cleared: `leg ${id} rules end date is not its own deadline` };
    if (!yesNo(m)) return { cleared: `leg ${id} is no longer a Yes/No market` };
    const r = legCreatedRange(m);
    if (!stored.created) return { cleared: `leg ${id} has no stored creation range` }; // fail closed
    if (!r || r.lo !== stored.created.lo || r.hi !== stored.created.hi) return { cleared: `leg ${id} creation time changed` };
  }
  let liveStructure = null;
  if (liveCurve.length >= 2) {
    liveStructure = classifyEventStructure(sub(event, liveCurve));
    const ids = liveCurve.map((m) => String(m.id)).join(',');
    if (!usable(liveStructure)) return { cleared: `legs ${ids} no longer classify as a verified ladder` };
    const kept = new Set(liveStructure.legs.map((l) => String(l.marketId)));
    const dropped = liveCurve.map((m) => String(m.id)).filter((id) => !kept.has(id));
    if (dropped.length) return { cleared: `leg ${dropped.join(',')} dropped by classification` };
    const L = liveStructure.legs;
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      if (!both(liveStructure, L[i], L[j])) return { cleared: `legs ${L[i].marketId},${L[j].marketId} no longer verify together` };
    }
  }

  // Candidates: live legs outside the curve, in deadline order so an added leg is checked against earlier additions.
  const members = prior.curve_legs.map((c) => ({ ...c }));
  const notComparable = [];
  const added = [];
  const cands = [];
  for (const m of liveAll) {
    const id = String(m.id);
    if (curve.has(id)) continue;
    const dl = legDeadline(m.question, m.endDate);
    if (dl.excluded) notComparable.push({ id, reason: dl.excluded });
    else cands.push({ m, id, iso: dl.iso, ms: dl.ms });
  }
  cands.sort((a, b) => a.ms - b.ms);
  for (const c of cands) {
    const anchors = liveCurve.concat(added.map((a) => a.m));
    // no live anchor: the leg cannot be shown comparable (the router may re-prove the event afresh, R13)
    if (!anchors.length) { notComparable.push({ id: c.id, reason: 'created_apart' }); continue; }
    const s = classifyEventStructure(sub(event, [...anchors, c.m]));
    const leg = usable(s) && deadlineRulesForm(c.m.description) === prior.rules_form
      ? s.legs.find((l) => String(l.marketId) === c.id) : null;
    if (!leg || members.some((x) => x.deadline === c.iso)) { notComparable.push({ id: c.id, reason: 'unparsed' }); continue; }
    const r = legCreatedRange(c.m);
    // the audited check, both ways, against every STORED range; a missing stored range fails closed
    const fits = r != null && members.every((x) => both(s, storedLeg(x), storedLeg({ created: r })));
    const liveOk = s.legs.every((l) => l === leg || !anchors.some((a) => String(a.id) === String(l.marketId))
      || both(s, l, leg));
    if (!fits || !liveOk) { notComparable.push({ id: c.id, reason: 'created_apart' }); continue; }
    added.push(c);
    members.push(entry(c.id, c.iso, r));
  }

  return { proof: {
    rules_form: prior.rules_form,
    proven_at: added.length ? new Date(now).toISOString() : prior.proven_at,
    curve_legs: members.sort((a, b) => (a.deadline < b.deadline ? -1 : a.deadline > b.deadline ? 1 : 0)),
    not_comparable: notComparable,
  } };
}
