// lib/record-store.mjs — signal record storage (SERVER-ONLY, service-role key). Never import into client code.
// Reads the edge/calibration event logs + anchors, reads the live signal_scores rows, and inserts scores
// insert-once (migration 0021: deny-all RLS, select+insert only). Every read is paged with a stable order
// (PostgREST 1,000-row cap). A missing calibration table (migration not applied) means "no calibration signals";
// any other error throws.
//
// LIVE row for a (kind, signal_id, basis) key = the chain tail: the row no other row supersedes.

import { createClient } from '@supabase/supabase-js';
import { readAllPages } from './screener-format.mjs';

let _client = null;
function db() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY; // server-only; never NEXT_PUBLIC_
  if (!url || !key) throw new Error('record-store: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

const CHUNK = 200;
const UNIQUE_VIOLATION = '23505';
// Same rule as lib/opportunities-read.mjs: only a genuinely missing TABLE degrades to empty.
const isMissingTable = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205'
  || /relation "[^"]+" does not exist|Could not find the table/i.test(e.message ?? ''));
const wrap = (what, e) => Object.assign(new Error(`record-store ${what}: ${e?.message ?? e}`), { code: e?.code });

export const scoreKey = (kind, signalId, basis) => `${kind}|${signalId}|${basis}`;

async function paged(what, build, { optional = false } = {}) {
  try {
    return await readAllPages(build);
  } catch (e) {
    if (optional && isMissingTable(e)) return [];
    throw wrap(what, e);
  }
}

async function readLog(client, { kind, events, anchors, idCol, payloadCol, optional }) {
  const [evRows, anRows] = await Promise.all([
    // closed events never qualify and anchors point at opened events
    paged(`read ${events}`, (from, to) => client.from(events).select(`seq, ${idCol}, kind, ${payloadCol}`)
      .in('kind', ['opened', 'resized']).order('seq', { ascending: true }).range(from, to), { optional }),
    paged(`read ${anchors}`, (from, to) => client.from(anchors).select(`${idCol}, opened_seq`)
      .order(idCol, { ascending: true }).range(from, to), { optional }),
  ]);
  const by = new Map();
  for (const r of evRows) {
    const id = r[idCol];
    if (!by.has(id)) by.set(id, { kind, signalId: id, events: [], anchorSeq: null });
    by.get(id).events.push({ seq: Number(r.seq), kind: r.kind, payload: r[payloadCol] });
  }
  for (const a of anRows) {
    const entry = by.get(a[idCol]);
    if (entry) entry.anchorSeq = Number(a.opened_seq); // an anchor's event is FK-guaranteed; no events => nothing to score
  }
  for (const entry of by.values()) entry.events.sort((x, y) => x.seq - y.seq); // defensive: lower seq first
  return [...by.values()];
}

/** @returns {Promise<{kind:'edge'|'calibration', signalId:string, events:{seq:number, kind:string, payload:object}[], anchorSeq:number|null}[]>} */
export async function readSignalLogs(client = db()) {
  const [edges, cal] = await Promise.all([
    readLog(client, { kind: 'edge', events: 'edge_events', anchors: 'edge_anchors', idCol: 'edge_id', payloadCol: 'edge', optional: false }),
    readLog(client, { kind: 'calibration', events: 'calibration_events', anchors: 'calibration_anchors', idCol: 'signal_id', payloadCol: 'signal', optional: true }),
  ]);
  return [...edges, ...cal];
}

/**
 * Chain tails of raw signal_scores rows (pure): the row per key that no other row supersedes. Shared by
 * readLiveScores and scripts/verify-scores.mjs. A key with two tails is reported in `duplicates`, not dropped.
 * @param {{id:number|string, kind:string, signal_id:string, basis:string, supersedes:number|string|null}[]} rows
 * @returns {{tails: Map<string, any>, duplicates: {key:string, ids:number[]}[]}}
 */
export function chainTails(rows) {
  const superseded = new Set(rows.filter((r) => r.supersedes != null).map((r) => Number(r.supersedes)));
  const tails = new Map();
  const dup = new Map();
  for (const r of rows) {
    const id = Number(r.id);
    if (superseded.has(id)) continue;
    const key = scoreKey(r.kind, r.signal_id, r.basis);
    if (tails.has(key)) {
      if (!dup.has(key)) dup.set(key, [Number(tails.get(key).id)]);
      dup.get(key).push(id);
      continue;
    }
    tails.set(key, r);
  }
  return { tails, duplicates: [...dup].map(([key, ids]) => ({ key, ids })) };
}

/** readLiveScores' summary of one raw live row. */
export const liveSummary = (r) => ({
  id: Number(r.id), status: r.status, pnl: r.pnl == null ? null : Number(r.pnl), reason: r.reason ?? null,
  legCount: Array.isArray(r.legs) ? r.legs.length : 0,
});

/**
 * Live (chain-tail) row per key.
 * @returns {Promise<Map<string, {id:number, status:'scored'|'void'|'excluded', pnl:number|null, reason:string|null, legCount:number}>>}
 *   keyed by scoreKey(kind, signalId, basis). legCount 0 = an exclusion written before resolution (legs '[]').
 */
export async function readLiveScores(client = db()) {
  const rows = await paged('read signal_scores', (from, to) => client.from('signal_scores')
    .select('id, kind, signal_id, basis, status, reason, pnl, legs, supersedes').order('id', { ascending: true }).range(from, to));
  const { tails, duplicates } = chainTails(rows);
  if (duplicates.length) {
    const { key, ids } = duplicates[0];
    throw new Error(`record-store readLiveScores: two live rows for ${key} (${ids[0]}, ${ids[1]})`);
  }
  const live = new Map();
  for (const [key, r] of tails) live.set(key, liveSummary(r));
  return live;
}

/**
 * The ONE mapping from a scoring result to a signal_scores row.
 * @param {{kind:string, signalId:string, basis:'qualified'|'anchor', eventSeq:number, result:object,
 *          status?:'excluded', reason?:string, supersedes?:number|null}} item
 *   result = scoreSignal(...) output with status 'scored' | 'void'. status/reason override (exclusion supersede).
 */
export function toRow({ kind, signalId, basis, eventSeq, result, status, reason, supersedes = null }) {
  const money = result.status === 'scored';
  const m = (v) => (money && v !== undefined ? v : null);
  return {
    kind, signal_id: signalId, basis, event_seq: eventSeq,
    status: status ?? result.status,
    reason: reason ?? (result.status === 'void' ? result.reason : null),
    legs: result.legs,
    resolution_sha256: result.resolutionSha256,
    shares: m(result.shares), cost: m(result.cost), fees: m(result.fees), paid: m(result.paid),
    pnl: m(result.pnl), ret: m(result.ret), promised_met: m(result.promisedMet), won: m(result.won),
    supersedes,
  };
}

const rowKey = (r) => scoreKey(r.kind, r.signal_id, r.basis);
// A row is "in" when its key has a live row: for an original, any live row; for a successor, a tail that is
// no longer the row it supersedes (ours or another run's).
const landed = (r, live) => {
  const l = live.get(rowKey(r));
  return !!l && (r.supersedes == null || l.id !== Number(r.supersedes));
};

/**
 * Plain insert in chunks of 200. A unique violation (23505) means another run may have won: the chunk is retried
 * row by row, then ONE live re-read must show a live row for every conflicting key, else throw. Finally every key is
 * re-read and must be live (an insert can silently no-op), else throw.
 * @param {Parameters<typeof toRow>[0][]} items
 */
export async function insertScores(items, client = db()) {
  if (!items.length) return;
  const rows = items.map(toRow);
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const { error } = await client.from('signal_scores').insert(part);
    if (!error) continue;
    if (error.code !== UNIQUE_VIOLATION) throw wrap('insert', error);
    const conflicted = [];
    for (const r of part) {
      const one = await client.from('signal_scores').insert([r]);
      if (!one.error) continue;
      if (one.error.code !== UNIQUE_VIOLATION) throw wrap('insert', one.error);
      conflicted.push({ r, error: one.error });
    }
    if (conflicted.length) {
      const live = await readLiveScores(client); // one re-read for every conflicting row of the chunk
      const lost = conflicted.find(({ r }) => !landed(r, live));
      if (lost) throw wrap(`insert ${rowKey(lost.r)} (unique violation, no live row)`, lost.error);
    }
  }
  const live = await readLiveScores(client);
  const missing = rows.filter((r) => !landed(r, live)).map(rowKey);
  if (missing.length) {
    throw new Error(`record-store insertScores: ${missing.length} row(s) not live after insert: ${missing.slice(0, 10).join(', ')}`);
  }
}
