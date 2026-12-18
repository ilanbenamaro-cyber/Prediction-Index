import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { writeScan, readCurrent } from '../lib/edges-store.mjs';
import { fakeDb } from './helpers/fake-postgrest.mjs';

// minimal in-memory supabase-js fake: insert/upsert/select/delete with eq/in/order/range
function fake(seed = {}, { hooks = {}, maxRows = 1000 } = {}) {
  const T = { edge_events: [], edge_anchors: [], edges_current: [], ...seed };
  const log = [];
  let seq = Math.max(0, ...T.edge_events.map((r) => r.seq));
  const pk = { edge_anchors: 'edge_id', edges_current: 'id' };
  const from = (t) => {
    const q = { op: 'select', rows: null, filters: [], ord: null, rng: null, lim: null, opts: {}, desc: [] };
    const b = {
      insert(rows) { q.op = 'insert'; q.rows = rows; return b; },
      upsert(rows, opts) { q.op = 'upsert'; q.rows = rows; q.opts = opts ?? {}; return b; },
      select() { return b; },
      delete() { q.op = 'delete'; return b; },
      eq(c, v) { q.filters.push((r) => r[c] === v); q.desc.push(['eq', c, v]); return b; },
      in(c, v) { q.filters.push((r) => v.includes(r[c])); q.desc.push(['in', c, v]); return b; },
      limit(n) { q.lim = n; return b; },
      order(c, o) { q.ord = [c, o?.ascending !== false]; return b; },
      range(a, z) { q.rng = [a, z]; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    function run() {
      log.push({ t, op: q.op, desc: q.desc, lim: q.lim });
      hooks[`${t}:${q.op}`]?.(T);
      if (q.op === 'insert') {
        for (const r of q.rows) T[t].push(t === 'edge_events' ? { ...r, seq: ++seq } : { ...r });
        return { data: null, error: null };
      }
      if (q.op === 'upsert') {
        for (const r of q.rows) {
          const i = T[t].findIndex((x) => x[pk[t]] === r[pk[t]]);
          if (i < 0) T[t].push({ ...r }); else if (!q.opts.ignoreDuplicates) T[t][i] = { ...T[t][i], ...r };
        }
        return { data: null, error: null };
      }
      if (q.op === 'delete') {
        T[t] = T[t].filter((r) => !q.filters.every((f) => f(r)));
        return { data: null, error: null };
      }
      let d = T[t].filter((r) => q.filters.every((f) => f(r)));
      if (q.ord) { const [c, asc] = q.ord; d = [...d].sort((x, y) => (x[c] < y[c] ? -1 : 1) * (asc ? 1 : -1)); }
      if (q.rng) d = d.slice(q.rng[0], q.rng[1] + 1);
      if (q.lim != null) d = d.slice(0, q.lim);
      d = d.slice(0, maxRows); // PostgREST max-rows cap
      return { data: d, error: null };
    }
    return b;
  };
  // this file pins the JS writer: log_scan (0029) is "not applied" here, so writeScan falls back to it (the RPC path is
  // test/log-scan-rpc.test.js); the fallback's loud log is silenced
  const rpc = (name) => { log.push({ t: `rpc:${name}`, op: 'rpc' }); return Promise.resolve({ data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name}` } }); };
  return { from, T, log, rpc };
}
mock.method(console, 'error', () => {});

const edge = (id, extra = {}) => ({ id, shares: 10, perShareCost: 0.9, netPerShare: 0.1, booksSha256: 'h', booksUsed: [{ t: 1 }], ...extra });
const diff = (o = [], r = [], c = []) => ({ opened: o, resized: r, closed: c });

test('normal open writes anchor from the first opened event', async () => {
  const c = fake();
  const a = edge('a');
  await writeScan({ next: new Map([['a', a]]), diff: diff([a]) }, c);
  assert.equal(c.T.edge_events.length, 1);
  assert.deepEqual(c.T.edge_anchors, [{ edge_id: 'a', opened_seq: 1, per_share_cost: 0.9, shares: 10 }]);
  assert.deepEqual(c.T.edges_current[0].logged_edge, a);
});

test('orphan earlier opened event (seq 5) -> anchor uses seq 5 values, not the new seq 6', async () => {
  const orphan = { seq: 5, edge_id: 'a', kind: 'opened', edge: edge('a', { shares: 7, perShareCost: 0.8 }) };
  const c = fake({ edge_events: [orphan] });
  const a = edge('a');
  await writeScan({ next: new Map([['a', a]]), diff: diff([a]) }, c);
  assert.equal(c.T.edge_events.length, 2);
  assert.deepEqual(c.T.edge_anchors, [{ edge_id: 'a', opened_seq: 5, per_share_cost: 0.8, shares: 7 }]);
});

test('anchor pointing elsewhere throws (a concurrent insert made ours a silent no-op)', async () => {
  const c = fake({}, { hooks: { 'edge_anchors:upsert': (T) => {
    if (!T.edge_anchors.length) T.edge_anchors.push({ edge_id: 'a', opened_seq: 99, per_share_cost: 1, shares: 1 });
  } } });
  const a = edge('a');
  await assert.rejects(writeScan({ next: new Map([['a', a]]), diff: diff([a]) }, c), /anchor for a/);
});

test('already-anchored id (re-opened edge) keeps its anchor and triggers no opened-event query', async () => {
  const anchor = { edge_id: 'a', opened_seq: 3, per_share_cost: 0.8, shares: 7 };
  const c = fake({ edge_events: [{ seq: 3, edge_id: 'a', kind: 'opened', edge: edge('a') }], edge_anchors: [{ ...anchor }] });
  const a = edge('a');
  await writeScan({ next: new Map([['a', a]]), diff: diff([a]) }, c);
  assert.deepEqual(c.T.edge_anchors, [anchor]);
  assert.equal(c.log.filter((l) => l.t === 'edge_events' && l.op === 'select').length, 0);
});

test('>1000 opened rows for an old id do not break a new id\'s anchor (bounded per-id lookup)', async () => {
  const old = Array.from({ length: 1500 }, (_, i) => ({ seq: i + 1, edge_id: 'old', kind: 'opened', edge: edge('old') }));
  const c = fake({ edge_events: old, edge_anchors: [{ edge_id: 'old', opened_seq: 1, per_share_cost: 0.9, shares: 10 }] });
  const o = edge('old'), n = edge('new', { shares: 4, perShareCost: 0.7 });
  await writeScan({ next: new Map([['old', o], ['new', n]]), diff: diff([o, n]) }, c);
  const anchorNew = c.T.edge_anchors.find((r) => r.edge_id === 'new');
  assert.deepEqual(anchorNew, { edge_id: 'new', opened_seq: 1502, per_share_cost: 0.7, shares: 4 });
  const evSelects = c.log.filter((l) => l.t === 'edge_events' && l.op === 'select');
  assert.equal(evSelects.length, 1);
  assert.equal(evSelects[0].lim, 1);
  assert.deepEqual(evSelects[0].desc.find((d) => d[1] === 'edge_id'), ['eq', 'edge_id', 'new']);
});

test('book-less opened/closed events throw before writing', async () => {
  const c = fake();
  const a = edge('a', { booksUsed: undefined });
  await assert.rejects(writeScan({ next: new Map([['a', a]]), diff: diff([a]) }, c), /no books/);
  await assert.rejects(writeScan({ next: new Map(), diff: diff([], [], [a]) }, c), /no books/);
  assert.equal(c.T.edge_events.length, 0);
});

test('unchanged id carries logged_edge forward; resized re-logs; closed deleted', async () => {
  const old = edge('a', { shares: 100 });
  const c = fake({ edges_current: [
    { id: 'a', edge: edge('a', { shares: 90 }), logged_edge: old, first_seen_at: 't0', updated_at: 't0' },
    { id: 'b', edge: edge('b'), logged_edge: edge('b'), first_seen_at: 't0', updated_at: 't0' },
  ] });
  const a2 = edge('a', { shares: 85 });
  await writeScan({ next: new Map([['a', a2]]), diff: diff([], [], [edge('b')]) }, c);
  assert.deepEqual(c.T.edges_current.map((r) => r.id), ['a']);
  assert.deepEqual(c.T.edges_current[0].logged_edge, old);
  assert.deepEqual(c.T.edges_current[0].edge, a2);
  assert.equal(c.T.edges_current[0].first_seen_at, 't0');
  const a3 = edge('a', { shares: 70 });
  await writeScan({ next: new Map([['a', a3]]), diff: diff([], [a3]) }, c);
  assert.deepEqual(c.T.edges_current[0].logged_edge, a3);
});

test('readCurrent returns { logged (diff fields only), firstSeenAt } from a projected select', async () => {
  const c = fakeDb({ edges_current: [{ id: 'a', edge: { x: 1 }, logged_edge: { id: 'a', shares: 3, x: 0, booksUsed: [[1]] }, first_seen_at: 't0' }] });
  assert.deepEqual([...(await readCurrent(c))], [['a', { logged: { id: 'a', shares: 3 }, firstSeenAt: 't0', absentScans: 0, gaps: 0 }]]);
});
