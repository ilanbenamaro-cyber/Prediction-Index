// lib/record-supersede.mjs — pure builders for operator exclusion / correction rows (owner decision O7).
// Rows are only ever appended: an exclusion or correction is a new signal_scores row that supersedes the live one.
// No I/O here. scripts/ops/record-supersede.mjs does the reading, dry-run printing and (with --apply) the insert.

import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/edges/detect.js';
import { qualifyingEvent } from '../core/record/score.js';

const KINDS = ['edge', 'calibration'];
const num = (v) => (v == null ? null : Number(v));
/** sha256 of canonicalJson([]) — the resolution hash of a pre-resolution exclusion (ruling R2). */
export const EMPTY_LEGS_SHA256 = createHash('sha256').update(canonicalJson([])).digest('hex');

/** Parse the operator CLI args (already stripped of --prod). Throws a usage Error on any problem.
 *  @returns {{mode:'exclude'|'correct', kind:'edge'|'calibration', signalId:string, reason:string|null, apply:boolean}} */
export function parseSupersedeArgs(argv) {
  const known = new Set(['--exclude', '--correct', '--reason', '--apply']);
  const val = {};
  let apply = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!known.has(a)) throw new Error(`unknown argument: ${a}`);
    if (a === '--apply') { apply = true; continue; }
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
    if (a in val) throw new Error(`${a} given twice`);
    val[a] = v;
  }
  if (('--exclude' in val) === ('--correct' in val)) throw new Error('give exactly one of --exclude / --correct');
  const mode = '--exclude' in val ? 'exclude' : 'correct';
  const target = val[`--${mode}`];
  const m = /^(edge|calibration):(.+)$/.exec(target);
  if (!m) throw new Error(`--${mode} expects <kind>:<signalId> with kind edge|calibration, got "${target}"`);
  const reason = val['--reason']?.trim() || null;
  if (mode === 'exclude' && !reason) throw new Error('--exclude needs --reason "<text>"');
  if (mode === 'correct' && '--reason' in val) throw new Error('--reason is only for --exclude');
  return { mode, kind: /** @type {'edge'|'calibration'} */ (m[1]), signalId: m[2], reason, apply }; // the regex admits only these two
}

/** A raw live signal_scores row -> the scoring-result shape toRow understands (numbers coerced). */
function resultOf(row) {
  return {
    status: row.pnl == null ? 'void' : 'scored', // toRow keeps money fields only for 'scored'
    legs: row.legs, resolutionSha256: row.resolution_sha256,
    shares: num(row.shares), cost: num(row.cost), fees: num(row.fees), paid: num(row.paid),
    pnl: num(row.pnl), ret: num(row.ret), promisedMet: row.promised_met ?? null, won: row.won ?? null,
  };
}

/**
 * Build the superseding item (input of record-store toRow / insertScores).
 * @param {{live:object|null, mode:'exclude'|'correct', reason?:string, rescored?:object,
 *          target?:{kind:string, signalId:string, basis:'qualified'|'anchor', eventSeq:number}}} p
 *   live = the RAW live signal_scores row (id, kind, signal_id, basis, event_seq, status, reason, legs,
 *   resolution_sha256, money columns), plus optional supersededBy (set => refused). target is required (and only
 *   used) when live is null: the exclusion of a signal not scored yet.
 * @returns {{kind:string, signalId:string, basis:'qualified'|'anchor', eventSeq:number, result:any, status?:'excluded',
 *   reason?:string, supersedes?:number|null}} the toRow / insertScores input
 */
export function buildSupersede({ live, mode, reason, rescored, target }) {
  if (mode !== 'exclude' && mode !== 'correct') throw new Error(`buildSupersede: unknown mode ${mode}`);
  if (live?.supersededBy != null) throw new Error(`buildSupersede: row ${live.id} is already superseded by ${live.supersededBy}`);
  const why = typeof reason === 'string' ? reason.trim() : '';

  if (!live) {
    if (mode === 'correct') throw new Error('buildSupersede: correct needs a live row');
    if (!why) throw new Error('buildSupersede: exclude needs a reason');
    if (!target || !KINDS.includes(target.kind) || !target.signalId || !['qualified', 'anchor'].includes(target.basis)
      || !Number.isInteger(target.eventSeq)) throw new Error('buildSupersede: exclude without a live row needs a valid target');
    return {
      kind: target.kind, signalId: target.signalId, basis: target.basis, eventSeq: target.eventSeq,
      result: { status: 'void', legs: [], resolutionSha256: EMPTY_LEGS_SHA256 }, // money stays null
      status: 'excluded', reason: why, supersedes: null,
    };
  }

  const base = { kind: live.kind, signalId: live.signal_id, basis: live.basis, eventSeq: Number(live.event_seq), supersedes: Number(live.id) };
  if (mode === 'exclude') {
    if (!why) throw new Error('buildSupersede: exclude needs a reason');
    if (live.status === 'excluded') throw new Error(`buildSupersede: row ${live.id} is already excluded`);
    return { ...base, result: resultOf(live), status: 'excluded', reason: why };
  }

  if (!rescored || rescored.status === 'open') throw new Error('buildSupersede: correct needs a settled rescore (result is open)');
  if (rescored.resolutionSha256 === live.resolution_sha256) throw new Error(`buildSupersede: rescore has the same resolution hash as row ${live.id}; nothing to correct`);
  if (live.status === 'excluded') return { ...base, result: rescored, status: 'excluded', reason: live.reason };
  return { ...base, result: rescored };
}

/**
 * Plan an --exclude: exclusion is per SIGNAL, not per basis (F1). If the signal has a qualifying event, its qualified
 * key is excluded (superseding the live row, or a pre-resolution row if none) AND a live anchor row, if any, is
 * excluded too. Otherwise the anchor key is excluded. A basis whose live row is already excluded is skipped and
 * reported; nothing left to write => refused (Error 'buildSupersede: ...').
 * @param {{lg:{kind:string, signalId:string, events:{seq:number, kind:string, payload:object}[], anchorSeq:number|null},
 *          tails:Map<string, any>, reason:string}} p tails = chain tails (raw rows) keyed by `${kind}|${signalId}|${basis}`
 * @returns {{items: ReturnType<typeof buildSupersede>[], skipped: string[]}}
 */
export function planExclusion({ lg, tails, reason }) {
  const key = (basis) => `${lg.kind}|${lg.signalId}|${basis}`;
  const events = [...lg.events].sort((a, b) => a.seq - b.seq);
  const qe = qualifyingEvent(events);
  const anchorEv = lg.anchorSeq == null ? null : events.find((e) => e.seq === Number(lg.anchorSeq)) ?? null;
  const liveA = tails.get(key('anchor')) ?? null;
  /** @type {{basis: 'anchor'|'qualified', eventSeq: number, live: any}[]} */
  const targets = [];
  if (qe) {
    targets.push({ basis: 'qualified', eventSeq: qe.seq, live: tails.get(key('qualified')) ?? null });
    if (liveA) targets.push({ basis: 'anchor', eventSeq: Number(liveA.event_seq), live: liveA });
  } else {
    if (!anchorEv) throw new Error(`buildSupersede: ${lg.kind}:${lg.signalId} has no qualifying event and no anchor event`);
    targets.push({ basis: 'anchor', eventSeq: anchorEv.seq, live: liveA });
  }
  const items = [];
  const skipped = [];
  for (const t of targets) {
    if (t.live?.status === 'excluded') { skipped.push(`${t.basis}: row #${t.live.id} already excluded (${t.live.reason ?? 'no reason'})`); continue; }
    items.push(buildSupersede({ live: t.live, mode: 'exclude', reason,
      target: { kind: lg.kind, signalId: lg.signalId, basis: t.basis, eventSeq: t.eventSeq } }));
  }
  if (!items.length) throw new Error(`buildSupersede: ${lg.kind}:${lg.signalId} is already excluded (${skipped.join('; ')})`);
  return { items, skipped };
}
