// lib/signal-log-store.mjs — the shared "current set + append-only event log + insert-once anchor" writer
// (SERVER-ONLY, service-role client). Extracted verbatim from lib/edges-store.mjs (phase 1) and parametrised by
// table/column names so edges and calibration signals are logged by the SAME code (design §5).
//
// writeScan, flags.scanRpc on (default; lib/flags.mjs): ONE rpc call, public.log_scan (migration 0029), does events ->
// anchors -> current upsert -> absent marks -> delete in one transaction; carried ids keep their logged baseline
// server-side and closed events take the row's logged state server-side, so the scan no longer re-reads logged
// states. The args come from buildLogScanArgs (pure). Falls back to the JS writer, loudly, when the RPC is missing
// (PGRST202 / 42883: 0029 not applied), when the store has no 0028 columns, or when the args exceed
// LOG_SCAN_MAX_BYTES (gotcha 13: a multi-MB body can 520). Any other RPC error throws; nothing was written.
//
// The JS writer (flags.scanRpc off, kept one week after 0029 reaches prod) is NOT a single transaction (supabase-js
// has no multi-statement transactions). Order: events -> anchors -> current upsert -> current delete. A crash part-way
// leaves the event log AHEAD of the current table (over-reports), never the current table silently diverging from the
// log; the next scan re-diffs against the stale current table and re-emits.
//
// Close grace (plan R2, migration 0028): `absent_scans` / `gaps` on the current table. readCurrent reads them (an id's
// absentScans / gaps); writeScan stores diff.absent (id -> consecutive missed scans, the row is kept, payload / logged /
// updated_at untouched) and sets absent_scans 0 on every id in `next`, gaps + 1 on diff.returned. Without 0028 (the
// column is missing: 42703) readCurrent logs SCAN GRACE OFF loudly, reads the old columns and tags its map
// `graceColumns = false` (lib/scan-run.mjs then diffs with grace 0: the old behaviour) and writeScan sends no grace
// columns.

import { flags } from './flags.mjs';

const CHUNK = 200;
export const LOG_SCAN_RPC = 'log_scan';
export const LOG_SCAN_MAX_BYTES = 4 * 1024 * 1024;
/** 0029 not applied: PostgREST PGRST202 (not in the schema cache) or Postgres 42883 (undefined function). */
export const isMissingRpc = (e) => !!e && (e.code === 'PGRST202' || e.code === '42883' || /Could not find the function/i.test(e.message ?? ''));
const chunks = (arr, n = CHUNK) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

// The logged fields the diff reads (lib/edges-diff.mjs isResized + core/record/value.js isCounted, scan-run
// diffCalibration's binsVersion / binKey, and id). Read with PostgREST JSON path aliases (`l_<f>:<col>-><f>`): `->`
// returns the jsonb value, so numbers/booleans/strings arrive as the same JSON types as the whole column. A field that
// comes back null is omitted from the rebuilt object, so an ABSENT key reads as undefined exactly as before (every
// payload the scan writes carries all of these as non-null values; a stored JSON null would read as undefined).
export const LOGGED_DIFF_FIELDS = ['id', 'kind', 'tradable', 'net', 'evPerShare', 'shares', 'netPerShare', 'binsVersion', 'binKey', 'computedAt'];
export const PARTIAL = Symbol('partial-logged');
export const GRACE_COLS = 'absent_scans,gaps';
/** 0028 not applied: PostgREST 42703 naming absent_scans / gaps (any other error is real). */
export const isMissingGraceColumn = (e) => !!e && (e.code === '42703' || e.code === 'PGRST204')
  && /\b(absent_scans|gaps)\b/.test(e.message ?? '');
const alias = (f) => `l_${f}`;
function partialLogged(row) {
  const o = {};
  for (const f of LOGGED_DIFF_FIELDS) {
    const v = row[alias(f)];
    if (v !== null && v !== undefined) o[f] = v;
  }
  Object.defineProperty(o, PARTIAL, { value: true, enumerable: false });
  return o;
}

/** One current row (readers: edge detail, drawer) with 0028's absent_scans / gaps; without them (42703) the old
 *  columns, loudly. Returns the supabase-js response ({ data, error }). */
export async function readCurrentRow(client, table, cols, id, log = console.error) {
  const a = await client.from(table).select(`${cols}, absent_scans, gaps`).eq('id', id).maybeSingle();
  if (!a.error || !isMissingGraceColumn(a.error)) return a;
  log(`READ FALLBACK: ${table}.absent_scans/gaps missing (${a.error.code}) — apply migration 0028`);
  return client.from(table).select(cols).eq('id', id).maybeSingle();
}

const hasBooks = (e) => {
  const b = e.booksUsed;
  return b != null && (Array.isArray(b) ? b.length > 0 : Object.keys(b).length > 0);
};

/**
 * The log_scan RPC arguments for one scan (pure). `kind` 'edge' | 'calibration'; `next` Map<id, payload>; `diff` from
 * diffEdges / diffCalibration (closed entries may be PARTIAL: only their id is sent, the server takes the logged state);
 * `closeReasons` Map<id, reason> (calibration). Order is kept: events are written opened, resized, closed, each in
 * diff order (the JS writer's order).
 * @returns {{p_kind: string, p_next: {id: string, payload: object}[], p_diff: object}}
 */
export function buildLogScanArgs({ kind, next, diff, at, closeReasons = null }) {
  if (kind !== 'edge' && kind !== 'calibration') throw new Error(`buildLogScanArgs: unknown kind ${kind}`);
  return {
    p_kind: kind,
    p_next: [...next].map(([id, payload]) => ({ id, payload })),
    p_diff: {
      at,
      opened: diff.opened.map((e) => e.id),
      resized: diff.resized.map((e) => e.id),
      closed: diff.closed.map((e) => (kind === 'calibration' ? { id: e.id, reason: closeReasons?.get(e.id) ?? null } : { id: e.id })),
      absent: [...(diff.absent ?? new Map())].map(([id, n]) => ({ id, n })),
      returned: [...(diff.returned ?? new Set())],
    },
  };
}

/**
 * @param {{client: any, current: string, events: string, anchors: string, idCol: string, payloadCol: string,
 *          loggedCol: string, label: string, anchorRow: (payload: any) => object,
 *          eventExtra?: (kind: string, payload: any, ctx: any) => object, log?: (msg: string) => void,
 *          rpcKind?: string|null, scanRpc?: boolean}} o
 */
export function makeSignalLogStore({ client, current, events, anchors, idCol, payloadCol, loggedCol, label, anchorRow, eventExtra, log = console.error, rpcKind = null, scanRpc = flags.scanRpc }) {
  const fail = (what, error) => { throw new Error(`${label} ${what}: ${error.message}`); };

  const loggedSelect = `id,first_seen_at,${LOGGED_DIFF_FIELDS.map((f) => `${alias(f)}:${loggedCol}->${f}`).join(',')}`;

  /** Light read for the diff: per id, first_seen_at + only LOGGED_DIFF_FIELDS of the last logged state (never the
   *  display payload, never booksUsed). `logged` is tagged PARTIAL: writeScan swaps closed entries for the full row.
   *  @returns {Promise<{ out?: Map<string, any> & { graceColumns?: boolean }, error?: any }>} `out` maps id → {logged, firstSeenAt, …} */
  async function readCurrentWith(cols, grace) {
    const out = /** @type {Map<string, any> & { graceColumns?: boolean }} */ (new Map());
    out.graceColumns = grace;
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client.from(current).select(cols).order('id').range(from, from + 999);
      if (error) return { error };
      for (const r of data) {
        const e = { logged: partialLogged(r), firstSeenAt: r.first_seen_at };
        if (grace) { e.absentScans = Number(r.absent_scans ?? 0); e.gaps = Number(r.gaps ?? 0); }
        out.set(r.id, e);
      }
      if (data.length < 1000) return { out };
    }
  }
  async function readCurrent() {
    const a = await readCurrentWith(`${loggedSelect},${GRACE_COLS}`, true);
    if (a.out) return a.out;
    if (!isMissingGraceColumn(a.error)) fail('readCurrent', a.error);
    log(`SCAN GRACE OFF: ${current}.absent_scans/gaps missing (${a.error.code}) — apply migration 0028; closing on the first missed scan (old behaviour)`);
    const b = await readCurrentWith(loggedSelect, false);
    if (b.error) fail('readCurrent', b.error);
    return b.out;
  }

  /** Full logged state for these ids (`.in` chunks of CHUNK). @returns {Promise<Map<string, object>>} */
  async function readLogged(ids, what) {
    const got = new Map();
    for (const part of chunks([...new Set(ids)])) {
      const { data, error } = await client.from(current).select(`id,${loggedCol}`).in('id', part);
      if (error) fail(what, error);
      for (const r of data) got.set(r.id, r[loggedCol]);
    }
    return got;
  }

  /** Persist one scan. `next` = Map<id,payload>; `diff` = diffEdges(prev, next); `prev` = the readCurrent() map the
   *  diff was computed from (re-read when absent). One log_scan transaction, or the JS writer — see header.
   *  @returns {Promise<{via: 'rpc' | 'js', fallback?: string, result?: object}>} */
  async function writeScan(args) {
    const at = new Date().toISOString();
    const prev = args.prev ?? await readCurrent();
    if (!scanRpc || !rpcKind) return { via: 'js', ...(await writeScanJs({ ...args, prev }, at)) };
    if (prev.graceColumns === false) {
      log(`SCAN RPC SKIPPED: ${current} has no absent_scans column (0028 missing); using the JS writer`);
      return { via: 'js', fallback: 'no_0028', ...(await writeScanJs({ ...args, prev }, at)) };
    }
    const { next, diff } = args;
    for (const e of diff.opened) if (!hasBooks(e)) throw new Error(`${label}: opened event for ${e.id} has no books`);
    const body = buildLogScanArgs({ kind: rpcKind, next, diff, at, closeReasons: args.closeReasons });
    const bytes = Buffer.byteLength(JSON.stringify(body));
    if (bytes > LOG_SCAN_MAX_BYTES) {
      log(`SCAN RPC SKIPPED: ${label} log_scan body ${bytes} bytes > ${LOG_SCAN_MAX_BYTES}; using the JS writer (not atomic)`);
      return { via: 'js', fallback: 'too_large', ...(await writeScanJs({ ...args, prev }, at)) };
    }
    const { data, error } = await client.rpc(LOG_SCAN_RPC, body);
    if (!error) return { via: 'rpc', result: data };
    if (!isMissingRpc(error)) fail(LOG_SCAN_RPC, error);
    log(`SCAN RPC MISSING: ${LOG_SCAN_RPC} (${error.code ?? 'no code'}) — apply migration 0029; using the JS writer (not atomic)`);
    return { via: 'js', fallback: 'rpc_missing', ...(await writeScanJs({ ...args, prev }, at)) };
  }

  /** The multi-request JS writer (flags.scanRpc off, or a fallback). Not atomic — see header. */
  async function writeScanJs({ next, diff: diffIn, prev, ...ctx }, at) {
    const graceCols = prev.graceColumns !== false;
    const absent = diffIn.absent ?? new Map();
    const returned = diffIn.returned ?? new Set();
    if (!graceCols && absent.size) throw new Error(`${label}: diff keeps ${absent.size} absent id(s) but ${current} has no absent_scans column (apply 0028)`);
    for (const id of absent.keys()) if (next.has(id) || !prev.has(id)) throw new Error(`${label}: absent id ${id} must be in prev and not in next`);
    // Every read happens BEFORE the first write, so a failed read writes nothing.
    // (a) closed events carry the FULL last logged state (books): fetched only for closed ids that were read light.
    // (b) carried ids (in next and prev, not re-logged) keep their logged state, which the upsert must re-send in full
    //     (logged is NOT NULL, so a row without it fails on the upsert's insert arm): fetched for those ids only.
    //     An id gone from the table since `prev` was read is treated as new, as the old re-read did.
    const partialClosed = diffIn.closed.filter((e) => e?.[PARTIAL]).map((e) => e.id);
    const relog = new Set([...diffIn.opened, ...diffIn.resized].map((e) => e.id));
    const carried = [...next.keys()].filter((id) => prev.has(id) && !relog.has(id));
    const fetched = partialClosed.length || carried.length ? await readLogged([...partialClosed, ...carried], 'read logged') : new Map();
    const lost = partialClosed.filter((id) => !fetched.has(id));
    if (lost.length) throw new Error(`${label}: closed id(s) left ${current} mid-scan (overlapping scan?): ${lost.slice(0, 5).join(', ')}`);
    const diff = { ...diffIn, closed: diffIn.closed.map((e) => (e?.[PARTIAL] ? fetched.get(e.id) : e)) };
    const carriedLogged = new Map(carried.filter((id) => fetched.has(id)).map((id) => [id, fetched.get(id)]));
    const vanished = new Set(carried.filter((id) => !fetched.has(id)));
    const eventRow = (kind, p) => ({
      [idCol]: p.id, kind, at, [payloadCol]: p, books: p.booksUsed ?? null, books_sha256: p.booksSha256 ?? null,
      ...(eventExtra ? eventExtra(kind, p, ctx) : {}),
    });

    // never write a book-less opened/closed event (a closed event carries the last LOGGED books)
    for (const [kind, list] of [['opened', diff.opened], ['closed', diff.closed]]) {
      for (const e of list) if (!hasBooks(e)) throw new Error(`${label}: ${kind} event for ${e.id} has no books`);
    }

    // 1. events
    const rowsEv = [
      ...diff.opened.map((e) => eventRow('opened', e)),
      ...diff.resized.map((e) => eventRow('resized', e)),
      ...diff.closed.map((e) => eventRow('closed', e)),
    ];
    for (const part of chunks(rowsEv)) {
      const { error } = await client.from(events).insert(part);
      if (error) fail('insert events', error);
    }

    // 2. anchors (insert-once). Only ids with NO anchor yet are looked up; a re-opened id keeps its first anchor.
    //    For each, the EARLIEST opened event (covers orphan events from a crashed earlier scan) is read with a
    //    bounded per-id query (limit 1) — an unbounded .in() read hits PostgREST's 1000-row cap once old ids
    //    accumulate opened events. Then re-read and throw unless the anchor points at that event (ignoreDuplicates
    //    silently no-ops, gotcha 8).
    const openedIds = [...new Set(diff.opened.map((e) => e.id))];
    for (const part of chunks(openedIds, 100)) {
      const pre = await client.from(anchors).select(idCol).in(idCol, part);
      if (pre.error) fail('read existing anchors', pre.error);
      const anchored = new Set(pre.data.map((r) => r[idCol]));
      const need = part.filter((id) => !anchored.has(id));
      if (!need.length) continue;
      const rows = [];
      for (const group of chunks(need, 10)) {
        const firsts = await Promise.all(group.map(async (id) => {
          const { data, error } = await client.from(events).select(`seq,${idCol},${payloadCol}`)
            .eq(idCol, id).eq('kind', 'opened').order('seq', { ascending: true }).limit(1);
          if (error) fail('read first opened event', error);
          const ev = data?.[0];
          if (!ev) throw new Error(`${label}: no opened event found for ${id} after insert`);
          return { [idCol]: id, opened_seq: ev.seq, ...anchorRow(ev[payloadCol]) };
        }));
        rows.push(...firsts);
      }
      const up = await client.from(anchors).upsert(rows, { onConflict: idCol, ignoreDuplicates: true });
      if (up.error) fail('insert anchors', up.error);
      const back = await client.from(anchors).select(`${idCol},opened_seq`).in(idCol, need);
      if (back.error) fail('confirm anchors', back.error);
      const have = new Map(back.data.map((r) => [r[idCol], Number(r.opened_seq)]));
      for (const r of rows) {
        if (have.get(r[idCol]) !== Number(r.opened_seq)) {
          throw new Error(`${label}: anchor for ${r[idCol]} is ${have.get(r[idCol])}, expected first opened seq ${r.opened_seq}`);
        }
      }
    }

    // 3. current: upsert next (keep first_seen_at; logged = payload on opened/resized, else carried), then delete
    //    ids not in next
    //    first_seen_at and the existing id set come from `prev`; carried logged states were fetched above.
    //    With 0028: absent_scans 0 for every id in next, gaps carried (+1 on a return within the grace; 0 for a new or
    //    vanished id); absent ids get only their new absent_scans (payload, logged, updated_at untouched).
    const rows = [...next].map(([id, p]) => {
      const known = prev.has(id) && !vanished.has(id);
      return {
        id, [payloadCol]: p,
        [loggedCol]: carriedLogged.has(id) ? carriedLogged.get(id) : p,
        first_seen_at: vanished.has(id) ? at : prev.get(id)?.firstSeenAt ?? at,
        updated_at: at,
        ...(graceCols ? { absent_scans: 0, gaps: (known ? prev.get(id).gaps ?? 0 : 0) + (known && returned.has(id) ? 1 : 0) } : {}),
      };
    });
    for (const part of chunks(rows)) {
      const { error } = await client.from(current).upsert(part, { onConflict: 'id' });
      if (error) fail(`upsert ${current}`, error);
    }
    const byCount = new Map();
    for (const [id, n] of absent) byCount.set(n, [...(byCount.get(n) ?? []), id]);
    for (const [n, ids] of byCount) {
      for (const part of chunks(ids, 100)) {
        const { error } = await client.from(current).update({ absent_scans: n }).in('id', part);
        if (error) fail(`mark absent ${current}`, error);
      }
    }
    const gone = [...prev.keys()].filter((id) => !next.has(id) && !absent.has(id));
    for (const part of chunks(gone, 100)) {
      const { error } = await client.from(current).delete().in('id', part);
      if (error) fail(`delete ${current}`, error);
    }
    return {};
  }

  return { readCurrent, writeScan };
}
