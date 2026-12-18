// lib/record-store.mjs — signal record storage (SERVER-ONLY, service-role key). Never import into client code.
// Reads the edge/calibration event logs + anchors, reads the live signal_scores rows, and inserts scores
// insert-once (migration 0021: deny-all RLS, select+insert only). Every read is paged with a stable order
// (PostgREST 1,000-row cap). A missing calibration table (migration not applied) means "no calibration signals";
// any other error throws.
//
// LIVE row for a (kind, signal_id, basis) key = the chain tail: the row no other row supersedes.

import { createClient } from '@supabase/supabase-js';
import { readAllPages } from './screener-format.mjs';
import { selectCandidates } from './score-run.mjs';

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
// The scorer's FIRST pass reads only what candidate selection and the due order read: isCounted/valueUsdOf (kind,
// tradable, net, evPerShare, shares) and isDue (computedAt + daysToResolution for edges, endDate for calibration), plus
// perShareCost. Each list is a subset of its full list, so a light payload agrees with the full one on every field
// selection reads; the full payload is then fetched only for the chosen events (readUnscoredSignalLogs).
export const EDGE_LIGHT_FIELDS = ['tradable', 'net', 'shares', 'perShareCost', 'computedAt', 'daysToResolution'];
export const CAL_LIGHT_FIELDS = ['kind', 'tradable', 'evPerShare', 'shares', 'perShareCost', 'endDate'];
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
const EVENT_PAGE = 1000; // PostgREST max-rows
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
const EDGE_LOG = { kind: 'edge', events: 'edge_events', anchors: 'edge_anchors', idCol: 'edge_id', payloadCol: 'edge', fields: EDGE_PAYLOAD_FIELDS, lightFields: EDGE_LIGHT_FIELDS, optional: false };
const CAL_LOG = { kind: 'calibration', events: 'calibration_events', anchors: 'calibration_anchors', idCol: 'signal_id', payloadCol: 'signal', fields: CAL_PAYLOAD_FIELDS, lightFields: CAL_LIGHT_FIELDS, optional: true };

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
// Prod's event tables cancel statements under concurrent load (57014 statement timeout). Measured read-only on prod
// 2026-12-18: 4 parallel id chunks per table failed 5 runs in 7 (the old offset-paged read failed every time); 2 passed
// 7 in 7 and ran faster (4.4-11.4 s). A light page is an idempotent read: a timed-out page is retried, nothing else
// is, then the error is thrown (fail loud).
const EVENT_READ_PARALLEL = 2;
export const TIMEOUT_RETRIES = 2;
const STATEMENT_TIMEOUT = '57014';

/** Phase 1: light events (seq, id, kind + lightFields) of every anchored, non-final signal (and, with `only`, only the
 *  `kind|signalId` keys in it). Id chunks of <= 200, each paged by KEYSET (seq > last, order by seq, limit 1000), never
 *  by offset. `anRows` = this table's anchors when the caller already read them. */
async function readUnscoredLightLog(client, cfg, final, only = null, lightFields = cfg.lightFields) {
  const anRows = await readAnchors(client, cfg);
  const ids = anRows.map((a) => a[cfg.idCol])
    .filter((id) => !final.has(`${cfg.kind}|${id}`) && (!only || only.has(`${cfg.kind}|${id}`)));
  const parts = [];
  for (let i = 0; i < ids.length; i += EVENT_ID_CHUNK) parts.push(ids.slice(i, i + EVENT_ID_CHUNK));
  const light = { ...cfg, fields: lightFields };
  const readPart = async (part) => {
    const rows = [];
    for (let last = 0, tries = 0; ;) {
      const { data, error } = await eventsQuery(client, light).in(cfg.idCol, part).gt('seq', last)
        .order('seq', { ascending: true }).limit(EVENT_PAGE);
      if (error?.code === STATEMENT_TIMEOUT && tries < TIMEOUT_RETRIES) { tries++; continue; }
      tries = 0;
      if (error) {
        if (cfg.optional && isMissingTable(error)) return rows;
        throw wrap(`read ${cfg.events}`, error);
      }
      rows.push(...data);
      if (data.length < EVENT_PAGE) return rows;
      last = Number(data[data.length - 1].seq);
    }
  };
  const evRows = [];
  for (let i = 0; i < parts.length; i += EVENT_READ_PARALLEL) {
    const got = await Promise.all(parts.slice(i, i + EVENT_READ_PARALLEL).map(readPart));
    for (const rows of got) evRows.push(...rows);
  }
  return groupLog(light, evRows, anRows);
}

// The isCounted inputs only (core/record/value.js): what the verify-scores gate reads for EVERY event (qualifying-event
// checks, candidate selection). Subsets of the light lists, so they agree with the full payload on every field read.
export const EDGE_COUNTED_FIELDS = ['tradable', 'net'];
export const CAL_COUNTED_FIELDS = ['kind', 'tradable', 'evPerShare', 'shares'];

/** KEYSET pages (seq > after, order by seq, limit 1000) of one table's opened/resized events, `fields` only. A timed-out
 *  page is retried (TIMEOUT_RETRIES), then thrown. @returns {Promise<any[]>} raw rows */
async function readEventsKeyset(client, cfg, fields, after = 0) {
  const q = { ...cfg, fields };
  const rows = [];
  for (let last = after, tries = 0; ;) {
    const { data, error } = await eventsQuery(client, q).gt('seq', last).order('seq', { ascending: true }).limit(EVENT_PAGE);
    if (error?.code === STATEMENT_TIMEOUT && tries < TIMEOUT_RETRIES) { tries++; continue; }
    tries = 0;
    if (error) {
      if (cfg.optional && isMissingTable(error)) return rows;
      throw wrap(`read ${cfg.events}`, error);
    }
    rows.push(...data);
    if (data.length < EVENT_PAGE) return rows;
    last = Number(data[data.length - 1].seq);
  }
}

/**
 * The gate's whole-log read, light: every opened/resized event of both logs with only the isCounted fields (keyset by
 * seq), grouped like readSignalLogs (anchors attached). `lastSeq` per kind lets a caller read only what was appended
 * since (readSignalLogsAfter). @returns {Promise<{logs: Awaited<ReturnType<typeof readSignalLogs>>, lastSeq: {edge:number, calibration:number}}>}
 */
export async function readSignalLogsLight(client = db()) {
  const one = async (cfg, fields) => {
    const [evRows, anRows] = await Promise.all([readEventsKeyset(client, cfg, fields), readAnchors(client, cfg)]);
    return { logs: groupLog({ ...cfg, fields }, evRows, anRows), last: evRows.reduce((m, r) => Math.max(m, Number(r.seq)), 0) };
  };
  const [e, c] = await Promise.all([one(EDGE_LOG, EDGE_COUNTED_FIELDS), one(CAL_LOG, CAL_COUNTED_FIELDS)]);
  return { logs: [...e.logs, ...c.logs], lastSeq: { edge: e.last, calibration: c.last } };
}

/** Light events appended after lastSeq, merged into a COPY of logs (new signals get anchorSeq from a fresh anchor read).
 *  @returns {Promise<{logs: any[], lastSeq: {edge:number, calibration:number}, added:number}>} */
export async function readSignalLogsAfter(logs, lastSeq, client = db()) {
  const out = new Map(logs.map((l) => [`${l.kind}|${l.signalId}`, { ...l, events: [...l.events] }]));
  const next = { ...lastSeq };
  let added = 0;
  for (const [cfg, fields] of /** @type {Array<[typeof EDGE_LOG | typeof CAL_LOG, string[]]>} */ ([[EDGE_LOG, EDGE_COUNTED_FIELDS], [CAL_LOG, CAL_COUNTED_FIELDS]])) {
    const rows = await readEventsKeyset(client, cfg, fields, lastSeq[cfg.kind] ?? 0);
    if (!rows.length) continue;
    const anRows = await readAnchors(client, cfg);
    const fresh = groupLog({ ...cfg, fields }, rows, anRows);
    for (const f of fresh) {
      const key = `${f.kind}|${f.signalId}`;
      const cur = out.get(key);
      if (cur) { cur.events.push(...f.events); cur.events.sort((x, y) => x.seq - y.seq); cur.anchorSeq ??= f.anchorSeq; }
      else out.set(key, f);
    }
    added += rows.length;
    next[cfg.kind] = rows.reduce((m, r) => Math.max(m, Number(r.seq)), next[cfg.kind] ?? 0);
  }
  return { logs: [...out.values()], lastSeq: next, added };
}

/** Full payloads (EDGE_PAYLOAD_FIELDS / CAL_PAYLOAD_FIELDS) for these seqs per kind. Every seq must exist, else throw.
 *  @param {{edge?: number[], calibration?: number[]}} seqs @returns {Promise<{edge: Map<number, object>, calibration: Map<number, object>}>} */
export async function readFullPayloads(seqs, client = db()) {
  const [edge, calibration] = await Promise.all([
    readEventPayloads(client, EDGE_LOG, seqs.edge ?? []),
    readEventPayloads(client, CAL_LOG, seqs.calibration ?? []),
  ]);
  return { edge, calibration };
}

/** Phase 3: the full payload (cfg.fields) of these event seqs, `.in('seq')` chunks of <= 200. Every seq must come
 *  back (it was just read), else throw. @returns {Promise<Map<number, object>>} seq -> payload */
async function readEventPayloads(client, cfg, seqs) {
  const out = new Map();
  const want = [...new Set(seqs)];
  for (let i = 0; i < want.length; i += EVENT_ID_CHUNK) {
    const part = want.slice(i, i + EVENT_ID_CHUNK);
    const { data, error } = await client.from(cfg.events)
      .select(`seq, ${payloadSelect(cfg.payloadCol, cfg.fields)}`).in('seq', part);
    if (error) throw wrap(`read ${cfg.events} payloads`, error);
    for (const r of data) out.set(Number(r.seq), payloadOf(r, cfg.fields));
  }
  const missing = want.filter((q) => !out.has(q));
  if (missing.length) throw new Error(`record-store: ${cfg.events} seq(s) not found for payload read: ${missing.slice(0, 5).join(', ')}`);
  return out;
}

/**
 * The hourly scorer's read: like readSignalLogs, but only for anchored signals without a final live row
 * (finalSignalIds), so the read grows with the open signals, not the whole log. Two-phase: every event is read LIGHT
 * (EDGE_LIGHT_FIELDS / CAL_LIGHT_FIELDS); only the events selectCandidates picks carry the full payload
 * (EDGE_PAYLOAD_FIELDS / CAL_PAYLOAD_FIELDS), so runScore's own selectCandidates picks the same events and scores them
 * from full payloads. The other events keep light payloads (nothing downstream reads them). Starts from the anchors: a signal
 * with events but no anchor row (a scan that crashed between its event and anchor writes, healed by the next scan)
 * is not returned here; the verify-scores gate reads the full logs and still reports it (D20).
 * @param {Map<string, {legCount:number}>} live readLiveScores output
 * @returns {Promise<Awaited<ReturnType<typeof readSignalLogs>>>}
 */
export async function readUnscoredSignalLogs(live, client = db()) {
  const final = finalSignalIds(live);
  const [edges, cal] = await Promise.all([readUnscoredLightLog(client, EDGE_LOG, final), readUnscoredLightLog(client, CAL_LOG, final)]);
  return withChosenPayloads(client, edges, cal, live);
}

/**
 * The settled-first scorer's log read (lib/score-run.mjs, perf 2.8): readUnscoredSignalLogs restricted to the
 * `kind|signalId` keys in `only` (the signals that can be scored this run: every leg settled per gamma, or a live
 * pending row, or leg ids unknown). Same two phases, same result per signal (selectCandidates is per signal). Phase 1
 * reads only the isCounted fields (EDGE_COUNTED_FIELDS / CAL_COUNTED_FIELDS): selection reads nothing else, and the
 * chosen event's payload (all isDue and scoring reads) is then replaced by the full one.
 * @param {Map<string, {legCount:number}>} live @param {Set<string>} only
 * @returns {Promise<Awaited<ReturnType<typeof readSignalLogs>>>}
 */
export async function readSignalLogsFor(live, only, client = db()) {
  if (!only.size) return [];
  const final = finalSignalIds(live);
  const has = (kind) => [...only].some((k) => k.startsWith(`${kind}|`));
  const [edges, cal] = await Promise.all([
    has('edge') ? readUnscoredLightLog(client, EDGE_LOG, final, only, EDGE_COUNTED_FIELDS) : [],
    has('calibration') ? readUnscoredLightLog(client, CAL_LOG, final, only, CAL_COUNTED_FIELDS) : [],
  ]);
  return withChosenPayloads(client, edges, cal, live);
}

// Leg-id windows (readUnscoredLegs): on prod (2026-12-18) 62% of unscored edges have <= 8 legs, 20% 9-32, 6% more
// (max 98). Windows double (0..7, 8..15, 16..31, 32..63, then 64 at a time), each also reading the next index as a
// "more legs?" probe; only rows whose probe is non-null go on, so a row's null slots stay under its own leg count. A window is `m<k>:edge->legs-><k>->>marketId, s<k>:...->>side` (side: every leg has one,
// so a leg that exists but lacks a marketId is told apart from the end of the array).
export const LEG_FIRST_WINDOW = 8;
export const LEG_WINDOW = 64; // the widest window (keeps the select list ~4 KB)
const legWindowSelect = (col, from, to) => {
  const items = ['seq'];
  for (let k = from; k <= to; k++) items.push(`m${k}:${col}->legs->${k}->>marketId`, `s${k}:${col}->legs->${k}->>side`);
  return items.join(', ');
};

/** Edge leg market ids of these anchor (opened-event) seqs, by windows. A leg present (marketId or side non-null)
 *  without a marketId, or a present leg after an absent one, marks the row malformed (null). A seq not returned is
 *  absent from the map. @returns {Promise<Map<number, string[]|null>>} */
async function readEdgeLegIds(client, seqs) {
  const acc = new Map(); // seq -> { ids, bad }
  let pending = [...new Set(seqs)];
  for (let from = 0, width = LEG_FIRST_WINDOW; pending.length; from += width, width = Math.min(LEG_WINDOW, from)) {
    const to = from + width; // inclusive: index `to` is the probe (re-read as the next window's first leg)
    const next = [];
    for (let i = 0; i < pending.length; i += EVENT_ID_CHUNK) {
      const { data, error } = await client.from(EDGE_LOG.events).select(legWindowSelect(EDGE_LOG.payloadCol, from, to))
        .in('seq', pending.slice(i, i + EVENT_ID_CHUNK)).in('kind', ['opened', 'resized']);
      if (error) throw wrap(`read ${EDGE_LOG.events} leg ids`, error);
      for (const r of data) {
        const seq = Number(r.seq);
        const a = acc.get(seq) ?? { ids: [], bad: false };
        acc.set(seq, a);
        let ended = false;
        for (let k = from; k < to; k++) {
          const m = r[`m${k}`], s = r[`s${k}`];
          const present = m != null || s != null;
          if (!present) { ended = true; continue; }
          if (ended || m == null || m === '') a.bad = true; // a hole, or a leg without a marketId: malformed
          else a.ids.push(String(m));
        }
        if (!ended && (r[`m${to}`] != null || r[`s${to}`] != null)) next.push(seq);
      }
    }
    pending = next;
  }
  return new Map([...acc].map(([seq, a]) => [seq, a.bad || !a.ids.length ? null : a.ids]));
}

/** Calibration market id of these anchor seqs. @returns {Promise<Map<number, string[]|null>>} */
async function readCalLegIds(client, seqs) {
  const out = new Map();
  const want = [...new Set(seqs)];
  for (let i = 0; i < want.length; i += EVENT_ID_CHUNK) {
    const { data, error } = await client.from(CAL_LOG.events).select(`seq, m:${CAL_LOG.payloadCol}->>marketId`)
      .in('seq', want.slice(i, i + EVENT_ID_CHUNK)).in('kind', ['opened', 'resized']);
    if (error) {
      if (isMissingTable(error)) return out;
      throw wrap(`read ${CAL_LOG.events} leg ids`, error);
    }
    for (const r of data) out.set(Number(r.seq), r.m == null || r.m === '' ? null : [String(r.m)]);
  }
  return out;
}

/**
 * The settled-first scorer's first read: every anchored signal without a final live row, with the market ids of its
 * ANCHOR event's legs (a light `->>` projection: the anchors hold no leg ids). A signal's legs are the same in every
 * event: an edge id hashes its legs' token:side set (core/edges/detect.js edgeId; a CLOB token belongs to one market)
 * and a calibration id hashes its marketId + side (core/calibration/signal.js signalId). legIds null = unknown (a
 * malformed leg, or the anchor's event not returned): the scorer always reads such a signal, so its error is reported
 * exactly as before. @param {Map<string, {legCount:number}>} live
 * @returns {Promise<{kind:'edge'|'calibration', signalId:string, anchorSeq:number, legIds:string[]|null}[]>}
 */
export async function readUnscoredLegs(live, client = db()) {
  const final = finalSignalIds(live);
  const one = async (cfg, readIds) => {
    const an = (await readAnchors(client, cfg)).filter((a) => !final.has(`${cfg.kind}|${a[cfg.idCol]}`));
    const legs = an.length ? await readIds(client, an.map((a) => Number(a.opened_seq))) : new Map();
    return an.map((a) => ({ kind: cfg.kind, signalId: a[cfg.idCol], anchorSeq: Number(a.opened_seq), legIds: legs.get(Number(a.opened_seq)) ?? null }));
  };
  const [e, c] = await Promise.all([one(EDGE_LOG, readEdgeLegIds), one(CAL_LOG, readCalLegIds)]);
  return [...e, ...c];
}

async function withChosenPayloads(client, edges, cal, live) {
  // Phase 2: the same selection runScore makes (selectCandidates is pure). Phase 3: full payloads for its picks only.
  const { candidates } = selectCandidates([...edges, ...cal], live);
  const seqsOf = (kind) => candidates.filter((c) => c.kind === kind).map((c) => c.eventSeq);
  const [edgeFull, calFull] = await Promise.all([
    readEventPayloads(client, EDGE_LOG, seqsOf('edge')),
    readEventPayloads(client, CAL_LOG, seqsOf('calibration')),
  ]);
  const chosen = new Set(candidates.map((c) => `${c.kind}|${c.eventSeq}`));
  for (const [logs, full] of /** @type {Array<[any[], Map<number, any>]>} */ ([[edges, edgeFull], [cal, calFull]])) {
    for (const lg of logs) {
      for (const e of lg.events) if (chosen.has(`${lg.kind}|${e.seq}`)) e.payload = full.get(e.seq);
    }
  }
  return [...edges, ...cal];
}

/**
 * Chain tails of raw signal_scores rows (pure): the row per key that no other row supersedes. Shared by
 * readLiveScores and scripts/gates/verify-scores.mjs. A key with two tails is reported in `duplicates`, not dropped.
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

/** readLiveScores' summary of one raw live row: from the light read (`l0` = legs->0, null when legs is empty) or a
 *  full row (`legs`). legCount is 0/1 (has legs or not); every caller only tests 0 vs > 0. */
export const liveSummary = (r) => ({
  id: Number(r.id), status: r.status, pnl: r.pnl == null ? null : Number(r.pnl), reason: r.reason ?? null,
  legCount: ('l0' in r ? r.l0 != null : Array.isArray(r.legs) && r.legs.length > 0) ? 1 : 0,
});

// `l0:legs->0` instead of `legs`: liveSummary only needs to know whether legs is empty (a leg array is ~5 KiB/row).
export const LIVE_SCORES_SELECT = 'id, kind, signal_id, basis, status, reason, pnl, l0:legs->0, supersedes';

/**
 * Live (chain-tail) row per key.
 * @returns {Promise<Map<string, {id:number, status:'scored'|'void'|'excluded', pnl:number|null, reason:string|null, legCount:number}>>}
 *   keyed by scoreKey(kind, signalId, basis). legCount 0 = an exclusion written before resolution (legs '[]'), else 1.
 */
export async function readLiveScores(client = db()) {
  const rows = await paged('read signal_scores', (from, to) => client.from('signal_scores')
    .select(LIVE_SCORES_SELECT).order('id', { ascending: true }).range(from, to));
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

/** Columns returned by insertScores' inserts (PostgREST return=representation): enough to key a display row. */
export const INSERTED_COLS = 'id, kind, signal_id, basis, event_seq, supersedes';

/**
 * Plain insert in chunks of 200. A unique violation (23505) means another run may have won: the chunk is retried
 * row by row, then ONE live re-read must show a live row for every conflicting key, else throw. Finally every key is
 * re-read and must be live (an insert can silently no-op), else throw.
 * Returns the rows THIS call inserted (INSERTED_COLS; a row another run won is not among them), for the display write.
 * @param {Parameters<typeof toRow>[0][]} items
 * @returns {Promise<{id:number, kind:string, signal_id:string, basis:string, event_seq:number, supersedes:number|null}[]>}
 */
export async function insertScores(items, client = db()) {
  if (!items.length) return [];
  const rows = items.map(toRow);
  const inserted = [];
  const took = (data) => { if (Array.isArray(data)) inserted.push(...data); };
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const { data, error } = await client.from('signal_scores').insert(part).select(INSERTED_COLS);
    if (!error) { took(data); continue; }
    if (error.code !== UNIQUE_VIOLATION) throw wrap('insert', error);
    const conflicted = [];
    for (const r of part) {
      const one = await client.from('signal_scores').insert([r]).select(INSERTED_COLS);
      if (!one.error) { took(one.data); continue; }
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
  return inserted.map((r) => ({ ...r, id: Number(r.id), event_seq: Number(r.event_seq), supersedes: r.supersedes == null ? null : Number(r.supersedes) }));
}
