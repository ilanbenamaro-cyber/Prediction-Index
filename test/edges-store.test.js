import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeScan, readCurrent } from '../lib/edges-store.mjs';

// minimal in-memory supabase-js fake: insert/upsert/select/delete with eq/in/order/range
function fake(seed = {}) {
  const T = { edge_events: [], edge_anchors: [], edges_current: [], ...seed };
  let seq = Math.max(0, ...T.edge_events.map((r) => r.seq));
  const pk = { edge_anchors: 'edge_id', edges_current: 'id' };
  const from = (t) => {
    const q = { op: 'select', rows: null, filters: [], ord: null, rng: null, opts: {} };
    const b = {
      insert(rows) { q.op = 'insert'; q.rows = rows; return b; },
      upsert(rows, opts) { q.op = 'upsert'; q.rows = rows; q.opts = opts ?? {}; return b; },
      select() { return b; },
      delete() { q.op = 'delete'; return b; },
      eq(c, v) { q.filters.push((r) => r[c] === v); return b; },
      in(c, v) { q.filters.push((r) => v.includes(r[c])); return b; },
      order(c, o) { q.ord = [c, o?.ascending !== false]; return b; },
      range(a, z) { q.rng = [a, z]; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    function run() {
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
      return { data: d, error: null };
    }
    return b;
  };
  return { from, T };
}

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

test('anchor pointing elsewhere throws', async () => {
  const c = fake({ edge_anchors: [{ edge_id: 'a', opened_seq: 99, per_share_cost: 1, shares: 1 }] });
  const a = edge('a');
  await assert.rejects(writeScan({ next: new Map([['a', a]]), diff: diff([a]) }, c), /anchor for a/);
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

test('readCurrent returns { edge, logged }', async () => {
  const c = fake({ edges_current: [{ id: 'a', edge: { x: 1 }, logged_edge: { x: 0 } }] });
  assert.deepEqual([...(await readCurrent(c))], [['a', { edge: { x: 1 }, logged: { x: 0 } }]]);
});
