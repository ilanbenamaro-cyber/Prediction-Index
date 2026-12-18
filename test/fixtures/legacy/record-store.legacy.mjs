// LEGACY ORACLE — verbatim lib/record-store.mjs as of origin/main 6c30c47 (before the two-phase score read), imports
// re-pointed at lib/. Test-only: test/score-projection-equivalence.test.js runs it side by side. Do not edit.
// lib/record-store.mjs — signal record storage (SERVER-ONLY, service-role key). Never import into client code.
// Reads the edge/calibration event logs + anchors, reads the live signal_scores rows, and inserts scores
// insert-once (migration 0021: deny-all RLS, select+insert only). Every read is paged with a stable order
// (PostgREST 1,000-row cap). A missing calibration table (migration not applied) means "no calibration signals";
// any other error throws.
//
// LIVE row for a (kind, signal_id, basis) key = the chain tail: the row no other row supersedes.

import { createClient } from '@supabase/supabase-js';
import { readAllPages } from '../../../lib/screener-format.mjs';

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

// The payload fields the record reads (isCounted/valueUsdOf, scoreSignal, qualifyingEvent, the scorer's due order, the
// page's labels/links/bins/verify hash and the gate's replay). Selected one by one with PostgREST JSON path aliases
// (`p_<field>:<col>-><field>`) so booksUsed (the whole order-book witness) is never read on a run or a page load.
// `->` returns the jsonb value, so numbers/strings/arrays/objects arrive as the same JSON types as the whole column did.
// A field absent from the payload comes back null and is omitted from the rebuilt payload (null fields likewise:
// every reader treats null and absent the same).
export const EDGE_PAYLOAD_FIELDS = ['tradable', 'net', 'gross', 'shares', 'perShareCost', 'payout', 'legs', 'family',
  'eventId', 'eventSlug', 'eventTitle', 'booksSha256', 'computedAt', 'daysToResolution'];
export const CAL_PAYLOAD_FIELDS = ['kind', 'tradable', 'evPerShare', 'shares', 'perShareCost', 'perShareFee', 'marketId',
  'token', 'side', 'question', 'eventSlug', 'eventTitle', 'slug', 'binKey', 'binsVersion', 'bin', 'booksSha256', 'endDate'];
const alias = (f) => `p_${f}`;
const payloadSelect = (col, fields) => fields.map((f) => `${alias(f)}:${col}->${f}`).join(', ');
function payloadOf(row, fields) {
  const p = {};
  for (const f of fields) {
    const v = row[alias(f)];
    if (v !== null && v !== undefined) p[f] = v;
  }
  return p;
}

// closed events never qualify and anchors point at opened events
const eventsQuery = (client, { events, idCol, payloadCol, fields }) => client.from(events)
  .select(`seq, ${idCol}, kind, ${payloadSelect(payloadCol, fields)}`).in('kind', ['opened', 'resized']);
const readAnchors = (client, { anchors, idCol, optional }) => paged(`read ${anchors}`, (from, to) => client.from(anchors)
  .select(`${idCol}, opened_seq`).order(idCol, { ascending: true }).range(from, to), { optional });

async function readLog(client, cfg) {
  const { events, optional } = cfg;
  const [evRows, anRows] = await Promise.all([
    paged(`read ${events}`, (from, to) => eventsQuery(client, cfg).order('seq', { ascending: true }).range(from, to), { optional }),
    readAnchors(client, cfg),
  ]);
  return groupLog(cfg, evRows, anRows);
}

function groupLog({ kind, idCol, fields }, evRows, anRows) {
  const by = new Map();
  for (const r of evRows) {
    const id = r[idCol];
    if (!by.has(id)) by.set(id, { kind, signalId: id, events: [], anchorSeq: null });
    by.get(id).events.push({ seq: Number(r.seq), kind: r.kind, payload: payloadOf(r, fields) });
  }
  for (const a of anRows) {
    const entry = by.get(a[idCol]);
    if (entry) entry.anchorSeq = Number(a.opened_seq); // an anchor's event is FK-guaranteed; no events => nothing to score
  }
  for (const entry of by.values()) entry.events.sort((x, y) => x.seq - y.seq); // defensive: lower seq first
  return [...by.values()];
}

/** payload = only EDGE_PAYLOAD_FIELDS / CAL_PAYLOAD_FIELDS of the logged edge/signal (never booksUsed).
 *  @returns {Promise<{kind:'edge'|'calibration', signalId:string, events:{seq:number, kind:string, payload:object}[], anchorSeq:number|null}[]>} */
const EDGE_LOG = { kind: 'edge', events: 'edge_events', anchors: 'edge_anchors', idCol: 'edge_id', payloadCol: 'edge', fields: EDGE_PAYLOAD_FIELDS, optional: false };
const CAL_LOG = { kind: 'calibration', events: 'calibration_events', anchors: 'calibration_anchors', idCol: 'signal_id', payloadCol: 'signal', fields: CAL_PAYLOAD_FIELDS, optional: true };

export async function readSignalLogs(client = db()) {
  const [edges, cal] = await Promise.all([readLog(client, EDGE_LOG), readLog(client, CAL_LOG)]);
  return [...edges, ...cal];
}

/** `kind|signalId` of every signal with a FINAL live row: one that carries legs (scored, void, or an exclusion that
 *  already holds its would-be score). A pre-resolution exclusion (legCount 0) is not final. Its markets are closed,
 *  so a final signal gets no new events and can never become a candidate again.
 *  @param {Map<string, {legCount:number}>} live readLiveScores output @returns {Set<string>} */
export function finalSignalIds(live) {
  const out = new Set();
  for (const [key, l] of live) {
    if (l.legCount > 0) out.add(key.slice(0, key.lastIndexOf('|')));
  }
  return out;
}

const EVENT_ID_CHUNK = 200; // same id-list size lib/signal-log-store.mjs uses against these tables in prod
const EVENT_READ_PARALLEL = 4;

async function readUnscoredLog(client, cfg, final) {
  const anRows = await readAnchors(client, cfg);
  const ids = anRows.map((a) => a[cfg.idCol]).filter((id) => !final.has(`${cfg.kind}|${id}`));
  const parts = [];
  for (let i = 0; i < ids.length; i += EVENT_ID_CHUNK) parts.push(ids.slice(i, i + EVENT_ID_CHUNK));
  const evRows = [];
  for (let i = 0; i < parts.length; i += EVENT_READ_PARALLEL) {
    const got = await Promise.all(parts.slice(i, i + EVENT_READ_PARALLEL).map((part) => paged(`read ${cfg.events}`,
      (from, to) => eventsQuery(client, cfg).in(cfg.idCol, part).order('seq', { ascending: true }).range(from, to),
      { optional: cfg.optional })));
    for (const rows of got) evRows.push(...rows);
  }
  return groupLog(cfg, evRows, anRows);
}

/**
 * The hourly scorer's read: like readSignalLogs, but only for anchored signals without a final live row
 * (finalSignalIds), so the read grows with the open signals, not the whole log. Starts from the anchors: a signal
 * with events but no anchor row (a scan that crashed between its event and anchor writes, healed by the next scan)
 * is not returned here; the verify-scores gate reads the full logs and still reports it (D20).
 * @param {Map<string, {legCount:number}>} live readLiveScores output
 * @returns {Promise<Awaited<ReturnType<typeof readSignalLogs>>>}
 */
export async function readUnscoredSignalLogs(live, client = db()) {
  const final = finalSignalIds(live);
  const [edges, cal] = await Promise.all([readUnscoredLog(client, EDGE_LOG, final), readUnscoredLog(client, CAL_LOG, final)]);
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
