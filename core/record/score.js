// core/record/score.js — pure scoring of a published signal once its markets resolve. No I/O, no clock.
// Finality (spec §5, O8): settled = closed AND (uma 'resolved' OR resolutionStatus 'resolved');
// final = settled + clean 1/0 outcome; settled + unclean = void; any leg not settled => open.

import { createHash } from 'node:crypto';
import { canonicalJson } from '../edges/detect.js';
import { outcomeOf, parseGammaTime } from '../calibration/sample.js';
import { isCounted } from './value.js';

const r6 = (x) => Math.round(x * 1e6) / 1e6;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const DAY_MS = 86400000;
const AWAIT_DAYS = 7;

const isSettled = (m) => m.closed === true && (m.umaResolutionStatus === 'resolved' || m.resolutionStatus === 'resolved');

/** First counted opened/resized event (events in seq order). Closed events are ignored.
 *  @param {{seq:number, kind:string, payload:object}[]} events */
export function qualifyingEvent(events) {
  for (const e of events) {
    if (e.kind !== 'closed' && isCounted(e.payload)) return { seq: e.seq, payload: e.payload };
  }
  return null;
}

/** @param {object|undefined} market gamma market */
export function legState(market) {
  if (!market) return { state: 'open', record: null };
  const f = (k) => (market[k] === undefined ? null : market[k]);
  const record = {
    marketId: market.id == null ? null : String(market.id),
    closed: f('closed'),
    umaResolutionStatus: f('umaResolutionStatus'),
    resolutionStatus: f('resolutionStatus'),
    outcomes: f('outcomes'),
    outcomePrices: f('outcomePrices'),
    closedTime: f('closedTime'),
  };
  if (!isSettled(market)) return { state: 'open', record };
  const o = outcomeOf(market);
  if (o === null) return { state: 'void', record };
  return { state: 'final', won1: o, record };
}

/** @param {'edge'|'calibration'} kind @param {object} payload @param {Map<string, object>} marketsById */
export function scoreSignal(kind, payload, marketsById) {
  const defs = kind === 'calibration'
    ? [{ marketId: payload.marketId, token: payload.token, side: payload.side }]
    : payload.legs;
  const states = defs.map((l) => legState(marketsById.get(String(l.marketId))));
  if (states.some((s) => s.state === 'open')) return { status: 'open' };

  const legs = defs.map((l, i) => {
    const s = states[i];
    const won = s.state === 'final' ? (l.side === 'YES' ? s.won1 === 1 : s.won1 === 0) : null;
    return { ...s.record, token: l.token, side: l.side, won };
  });
  const resolutionSha256 = sha256(canonicalJson(legs));
  if (states.some((s) => s.state === 'void')) {
    return { status: 'void', reason: 'not_clean_outcome', legs, resolutionSha256 };
  }

  const shares = payload.shares;
  const nWon = legs.filter((l) => l.won).length;
  if (kind === 'calibration') {
    const won = legs[0].won;
    const cost = r6(shares * payload.perShareCost);
    const fees = r6(shares * payload.perShareFee);
    const paid = r6(shares * (won ? 1 : 0));
    const pnl = r6(paid - cost - fees);
    return { status: 'scored', legs, resolutionSha256, shares, cost, fees, paid, pnl,
      ret: r6(pnl / (cost + fees)), promisedMet: null, won };
  }
  const cost = r6(shares * payload.perShareCost);
  const fees = r6(payload.gross - payload.net);
  const paid = r6(shares * nWon);
  const pnl = r6(paid - cost - fees);
  return { status: 'scored', legs, resolutionSha256, shares, cost, fees, paid, pnl,
    ret: r6(pnl / (cost + fees)), promisedMet: nWon >= payload.payout, won: null };
}

/** True when some leg closed over 7 days ago but is still not settled.
 *  @param {(object|undefined)[]} markets @param {number} nowMs */
export function awaitingResolution(markets, nowMs) {
  return markets.some((m) => {
    if (!m || m.closed !== true || isSettled(m)) return false;
    const t = parseGammaTime(m.closedTime);
    return Number.isFinite(t) && nowMs - t > AWAIT_DAYS * DAY_MS;
  });
}
