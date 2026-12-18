// LEGACY ORACLE — verbatim lib/signal-log-store.mjs as of origin/main 6c30c47 (before the scan projections). Test-only:
// test/scan-projection-equivalence.test.js runs it side by side with the new code. Do not edit.
// lib/signal-log-store.mjs — the shared "current set + append-only event log + insert-once anchor" writer
// (SERVER-ONLY, service-role client). Extracted verbatim from lib/edges-store.mjs (phase 1) and parametrised by
// table/column names so edges and calibration signals are logged by the SAME code (design §5).
//
// writeScan is NOT a single transaction (supabase-js has no multi-statement transactions).
// Order: events -> anchors -> current upsert -> current delete. A crash part-way leaves the event log AHEAD of
// the current table (over-reports), never the current table silently diverging from the log; the next scan
// re-diffs against the stale current table and re-emits.

const CHUNK = 200;
const chunks = (arr, n = CHUNK) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

const hasBooks = (e) => {
  const b = e.booksUsed;
  return b != null && (Array.isArray(b) ? b.length > 0 : Object.keys(b).length > 0);
};

/**
 * @param {{client: any, current: string, events: string, anchors: string, idCol: string, payloadCol: string,
 *          loggedCol: string, label: string, anchorRow: (payload: any) => object,
 *          eventExtra?: (kind: string, payload: any, ctx: any) => object}} o
 */
export function makeSignalLogStore({ client, current, events, anchors, idCol, payloadCol, loggedCol, label, anchorRow, eventExtra }) {
  const fail = (what, error) => { throw new Error(`${label} ${what}: ${error.message}`); };

  /** @returns {Promise<Map<string, {edge: object, logged: object}>>} id -> latest scan + last logged state */
  async function readCurrent() {
    const out = new Map();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client.from(current).select(`id,${payloadCol},${loggedCol}`).order('id').range(from, from + 999);
      if (error) fail('readCurrent', error);
      for (const r of data) out.set(r.id, { edge: r[payloadCol], logged: r[loggedCol] });
      if (data.length < 1000) return out;
    }
  }

  /** Persist one scan. `next` = Map<id,payload>; `diff` = diffEdges(prev, next). Not atomic — see header. */
  async function writeScan({ next, diff, ...ctx }) {
    const at = new Date().toISOString();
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
    const existing = new Map();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client.from(current).select(`id,first_seen_at,${loggedCol}`).order('id').range(from, from + 999);
      if (error) fail('read existing', error);
      for (const r of data) existing.set(r.id, r);
      if (data.length < 1000) break;
    }
    const relog = new Set([...diff.opened, ...diff.resized].map((e) => e.id));
    const rows = [...next].map(([id, p]) => ({
      id, [payloadCol]: p,
      [loggedCol]: relog.has(id) || !existing.has(id) ? p : existing.get(id)[loggedCol],
      first_seen_at: existing.get(id)?.first_seen_at ?? at,
      updated_at: at,
    }));
    for (const part of chunks(rows)) {
      const { error } = await client.from(current).upsert(part, { onConflict: 'id' });
      if (error) fail(`upsert ${current}`, error);
    }
    const gone = [...existing.keys()].filter((id) => !next.has(id));
    for (const part of chunks(gone, 100)) {
      const { error } = await client.from(current).delete().in('id', part);
      if (error) fail(`delete ${current}`, error);
    }
  }

  return { readCurrent, writeScan };
}
