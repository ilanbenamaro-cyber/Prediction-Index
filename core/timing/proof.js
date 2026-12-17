// core/timing/proof.js — which legs of a gamma event form a proven nested deadline ladder (pure, no I/O).
//
// Consumes the edge screener's audited checks unchanged: classifyEventStructure (text-only structure, rules
// allow-list, live legs only) and deadlinePairVerified (legs created in one batch). The curve legs are the
// LARGEST group whose every pair verifies both ways; legs outside it are listed in not_comparable.
// The Proof is plain JSON: the record stores it (derived.timing.basis) and hands it back as `prior`, so a
// proven board stays proven (sticky) until a live curve leg stops verifying — reproveLadder then says why.
//
//   Proof = { rules_form: 'window'|'by', proven_at: ISO, curve_legs: gamma market ids (deadline order),
//             not_comparable: [{ id, reason: 'created_apart'|'end_date_mismatch'|'unparsed' }] }

import { classifyEventStructure, deadlineRulesForm, legCreatedRange } from '../edges/structure.js';
import { deadlinePairVerified } from '../edges/detect.js';
import { parseClobTokenIds } from '../fetch.js';
import { legDeadline } from './legs.js';

const live = (m) => m && m.active !== false && m.closed !== true && m.acceptingOrders !== false;
const liveMarkets = (event) => (Array.isArray(event?.markets) ? event.markets : [])
  .filter((m) => live(m) && parseClobTokenIds(m)?.length === 2);
const usable = (s) => s && s.family === 'deadline' && s.rulesWindow === true;
const sub = (event, markets) => ({ id: event.id, negRisk: event.negRisk, markets });
const both = (s, a, b) => deadlinePairVerified(s, a, b) && deadlinePairVerified(s, b, a);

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
    cands.push({ id, leg, ms: dl.ms, volume: Number(byId.get(id)?.volumeNum) || 0 });
  }
  cands.sort((a, b) => a.ms - b.ms);

  let best = null;
  for (const seed of cands) {
    const group = [seed];
    for (const c of cands) if (c !== seed && group.every((g) => both(s, g.leg, c.leg))) group.push(c);
    const score = { size: group.length, volume: group.reduce((t, g) => t + g.volume, 0),
      created: Math.min(...group.map((g) => g.leg.createdLo)) };
    if (!best || score.size > best.score.size
      || (score.size === best.score.size && (score.volume > best.score.volume
        || (score.volume === best.score.volume && score.created < best.score.created)))) best = { group, score };
  }
  if (!best || best.group.length < 2) return null;

  const inCurve = new Set(best.group.map((g) => g.id));
  for (const c of cands) if (!inCurve.has(c.id)) notComparable.push({ id: c.id, reason: 'created_apart' });
  return {
    rules_form: form,
    proven_at: new Date(now).toISOString(),
    curve_legs: best.group.sort((a, b) => a.ms - b.ms).map((g) => g.id),
    not_comparable: notComparable,
  };
}

/**
 * Re-check a stored proof against the live event: { proof } (curve kept, new legs joined or listed as
 * not_comparable) or { cleared: reason } when a live curve leg no longer verifies. Only live curve legs are
 * re-checked; closed ones stay as proven. A new leg joins only if it verifies against every curve leg we can
 * see (live or closed). A leg whose text/rules the classifier cannot read is 'unparsed'.
 */
export function reproveLadder(event, prior, now) {
  const markets = Array.isArray(event?.markets) ? event.markets : [];
  const byId = new Map(markets.map((m) => [String(m.id), m]));
  const curve = new Set(prior.curve_legs);
  const liveAll = liveMarkets(event);
  const liveCurve = liveAll.filter((m) => curve.has(String(m.id)));

  for (const m of liveCurve) {
    const id = String(m.id);
    if (deadlineRulesForm(m.description) !== prior.rules_form) return { cleared: `leg ${id} rules no longer verify` };
    const dl = legDeadline(m.question, m.endDate);
    if (dl.excluded) return { cleared: `leg ${id} ${dl.excluded}` };
  }
  if (liveCurve.length >= 2) {
    const s = classifyEventStructure(sub(event, liveCurve));
    const ids = liveCurve.map((m) => String(m.id)).join(',');
    if (!usable(s)) return { cleared: `legs ${ids} no longer classify as a verified ladder` };
    for (let i = 0; i < s.legs.length; i++) for (let j = i + 1; j < s.legs.length; j++) {
      if (!both(s, s.legs[i], s.legs[j])) return { cleared: `legs ${s.legs[i].marketId},${s.legs[j].marketId} no longer verify together` };
    }
  }

  // Candidates: live legs outside the curve, in deadline order so an added leg is checked against earlier additions.
  const members = new Map(); // id -> created range, every curve leg we can see
  for (const id of prior.curve_legs) { const r = legCreatedRange(byId.get(id)); if (r) members.set(id, r); }
  const notComparable = [];
  const added = [];
  const cands = [];
  for (const m of liveAll) {
    const id = String(m.id);
    if (curve.has(id)) continue;
    const dl = legDeadline(m.question, m.endDate);
    if (dl.excluded) notComparable.push({ id, reason: dl.excluded });
    else cands.push({ m, id, ms: dl.ms });
  }
  cands.sort((a, b) => a.ms - b.ms);
  for (const c of cands) {
    const anchors = liveCurve.concat(added.map((a) => a.m));
    const s = anchors.length ? classifyEventStructure(sub(event, [...anchors, c.m])) : null;
    const leg = usable(s) && deadlineRulesForm(c.m.description) === prior.rules_form
      ? s.legs.find((l) => String(l.marketId) === c.id) : null;
    if (!leg) { notComparable.push({ id: c.id, reason: 'unparsed' }); continue; }
    const ok = [...members.values()].every((r) => deadlinePairVerified(s, { createdLo: r.lo, createdHi: r.hi }, leg)
      && deadlinePairVerified(s, leg, { createdLo: r.lo, createdHi: r.hi }));
    if (!ok) { notComparable.push({ id: c.id, reason: 'created_apart' }); continue; }
    added.push(c);
    members.set(c.id, { lo: leg.createdLo, hi: leg.createdHi });
  }

  // Insert additions by deadline among the stored order (closed legs may have no readable date; they keep place).
  const msOf = (id) => { const m = byId.get(id); const d = m ? legDeadline(m.question, m.endDate) : null; return d?.ms ?? null; };
  const curveLegs = [...prior.curve_legs];
  for (const a of added) {
    const at = curveLegs.findIndex((id) => { const t = msOf(id); return t != null && t > a.ms; });
    if (at < 0) curveLegs.push(a.id); else curveLegs.splice(at, 0, a.id);
  }
  return { proof: {
    rules_form: prior.rules_form,
    proven_at: added.length ? new Date(now).toISOString() : prior.proven_at,
    curve_legs: curveLegs,
    not_comparable: notComparable,
  } };
}
