// test/helpers/fake-log-scan.mjs — an in-memory twin of public.log_scan (supabase/migrations/0029_log_scan_rpc.sql) for
// the fake PostgREST (test/helpers/fake-postgrest.mjs `rpcs`). It follows the SQL statement by statement, on a COPY of
// the tables that replaces them only when every step succeeded (one transaction): any raise leaves T untouched.
// Errors are thrown as { code, message } (the fake answers them as PostgREST errors). The check constraints 0028 adds
// (absent_scans >= 0 and gaps >= 0) and the NOT NULL payload columns are enforced, so a fault test can make a late
// statement fail the way Postgres would.

const KIND = {
  edge: {
    current: 'edges_current',
    events: 'edge_events',
    anchors: 'edge_anchors',
    idCol: 'edge_id',
    payloadCol: 'edge',
    loggedCol: 'logged_edge',
    reason: false,
  },
  calibration: {
    current: 'calibration_current',
    events: 'calibration_events',
    anchors: 'calibration_anchors',
    idCol: 'signal_id',
    payloadCol: 'signal',
    loggedCol: 'logged_signal',
    reason: true,
  },
};
const raise = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const hasBooks = (b) => (Array.isArray(b) ? b.length > 0 : !!b && typeof b === 'object' && Object.keys(b).length > 0);

export function fakeLogScan(T, { p_kind: kind, p_next: next, p_diff: diff }) {
  const k = KIND[kind];
  if (!k) raise('22023', `log_scan: unknown kind ${kind}`);
  if (!Array.isArray(next) || !diff || typeof diff !== 'object' || Array.isArray(diff))
    raise('22023', 'log_scan: p_next must be an array and p_diff an object');
  const at = diff.at;
  if (!at || !Number.isFinite(Date.parse(at))) raise('22023', 'log_scan: p_diff.at is required');
  const opened = diff.opened ?? [],
    resized = diff.resized ?? [],
    returned = diff.returned ?? [];
  const closed = (diff.closed ?? []).map((c) => c.id);
  const relog = [...opened, ...resized];
  const nextOf = (id) => next.find((n) => n.id === id);

  for (const id of relog) if (!nextOf(id)) raise('22023', `log_scan: ${kind} id ${id} is not in p_next`);
  for (const id of opened) if (!hasBooks(nextOf(id).payload?.booksUsed)) raise('22023', `log_scan: opened event for ${id} has no books`);

  const W = structuredClone(T); // the transaction's view
  const cur = (W[k.current] ??= []);
  const evs = (W[k.events] ??= []);
  const anc = (W[k.anchors] ??= []);
  const row = (id) => cur.find((r) => r.id === id);
  for (const id of closed) if (!row(id)) raise('P0002', `log_scan: closed id ${id} left ${k.current} mid-scan (overlapping scan?)`);
  for (const id of closed) if (!hasBooks(row(id)[k.loggedCol]?.booksUsed)) raise('22023', `log_scan: closed event for ${id} has no books`);

  // 1. events (opened, resized, closed; each in diff order)
  let seq = Math.max(0, ...evs.map((e) => Number(e.seq) || 0));
  const reasonOf = new Map((diff.closed ?? []).map((c) => [c.id, c.reason ?? null]));
  const add = (id, kindEv, payload, reason) => {
    if (payload == null) raise('23502', `null value in column "${k.payloadCol}" of relation "${k.events}" violates not-null constraint`);
    evs.push({
      [k.idCol]: id,
      kind: kindEv,
      at,
      [k.payloadCol]: payload,
      books: payload.booksUsed ?? null,
      books_sha256: payload.booksSha256 ?? null,
      ...(k.reason ? { reason } : {}),
      seq: ++seq,
    });
  };
  let nEv = 0;
  for (const id of opened) {
    add(id, 'opened', nextOf(id).payload, null);
    nEv++;
  }
  for (const id of resized) {
    add(id, 'resized', nextOf(id).payload, null);
    nEv++;
  }
  for (const id of closed) {
    add(id, 'closed', row(id)[k.loggedCol], reasonOf.get(id) ?? null);
    nEv++;
  }

  // 2. anchors: insert-once at the earliest opened event, then confirm
  const need = [...new Set(opened)].filter((id) => !anc.some((a) => a[k.idCol] === id));
  const firstOpened = (id) => evs.filter((e) => e[k.idCol] === id && e.kind === 'opened').sort((a, b) => a.seq - b.seq)[0];
  let nAnc = 0;
  for (const id of need) {
    const f = firstOpened(id);
    if (!f || anc.some((a) => a[k.idCol] === id)) continue;
    const p = f[k.payloadCol];
    anc.push({
      [k.idCol]: id,
      opened_seq: f.seq,
      per_share_cost: p.perShareCost,
      shares: p.shares,
      ...(kind === 'calibration' ? { bins_version: p.binsVersion } : {}),
    });
    nAnc++;
  }
  for (const id of need) {
    if (anc.find((a) => a[k.idCol] === id)?.opened_seq !== firstOpened(id)?.seq) raise('P0001', `log_scan: anchor for ${id} is not its first opened event`);
  }

  // 3. current upsert
  for (const { id, payload } of next) {
    if (payload == null) raise('23502', `null value in column "${k.payloadCol}" of relation "${k.current}" violates not-null constraint`);
    const r = row(id);
    if (!r) {
      cur.push({ id, [k.payloadCol]: payload, [k.loggedCol]: payload, first_seen_at: at, updated_at: at, absent_scans: 0, gaps: 0 });
      continue;
    }
    r[k.payloadCol] = payload;
    if (relog.includes(id)) r[k.loggedCol] = payload;
    r.updated_at = at;
    r.absent_scans = 0;
    r.gaps = (r.gaps ?? 0) + (returned.includes(id) ? 1 : 0);
  }

  // 4. absent marks (check constraint absent_scans >= 0, 0028)
  let nAbs = 0;
  for (const { id, n } of diff.absent ?? []) {
    const r = row(id);
    if (!r) continue;
    if (!(Number(n) >= 0)) raise('23514', `new row for relation "${k.current}" violates check constraint "${k.current}_absent_scans_nonneg"`);
    r.absent_scans = Number(n);
    nAbs++;
  }

  // 5. delete closed
  const before = cur.length;
  W[k.current] = cur.filter((r) => !closed.includes(r.id));
  const nDel = before - W[k.current].length;

  if (nEv !== opened.length + resized.length + closed.length) raise('P0001', 'log_scan: event count mismatch');
  for (const key of Object.keys(W)) T[key] = W[key]; // commit
  return { events: nEv, anchors: nAnc, upserted: next.length, absent: nAbs, deleted: nDel };
}
