// test/calibration-store.test.js — migration 0020 static guards + calibration store with a fake client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  upsertSamples, recordMarkets, filterUnprocessed, readAggregates, writeBins, readLatestBins, writeCalScan, readCalCurrent,
} from '../lib/calibration-store.mjs';
import { fakeDb } from './helpers/fake-postgrest.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();

test('0020: six tables, RLS, grants, append-only revoke, RPC locked to service_role', () => {
  const up = sql('supabase/migrations/0020_calibration.sql');
  const tables = ['calibration_markets', 'calibration_samples', 'calibration_bins', 'calibration_current', 'calibration_events', 'calibration_anchors'];
  for (const t of tables) {
    assert.match(up, new RegExp(`create table if not exists public\\.${t} `));
    assert.match(up, new RegExp(`alter table public\\.${t} enable row level security;`));
  }
  assert.match(up, /revoke update, delete, truncate on public\.calibration_events, public\.calibration_anchors from anon, authenticated, service_role;/);
  assert.match(up, /grant select, insert on public\.calibration_events to service_role;/);
  assert.match(up, /grant select, insert on public\.calibration_anchors to service_role;/);
  assert.doesNotMatch(up, /grant[^;]*(update|delete|truncate)[^;]*calibration_(events|anchors)/);
  assert.match(up, /grant usage, select on sequence public\.calibration_events_seq_seq to service_role;/);
  assert.match(up, /revoke execute on function public\.calibration_aggregates\(\) from public, anon, authenticated;/);
  assert.match(up, /grant execute on function public\.calibration_aggregates\(\) to service_role;/);
  assert.match(up, /notify pgrst, 'reload schema';/);
  const down = sql('supabase/migrations/0020_calibration_down.sql');
  const order = ['calibration_aggregates', ...tables.slice().reverse()].map((t) => down.indexOf(t));
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), 'down drops in reverse order');
});

// minimal supabase-js fake (pattern of test/edges-store.test.js) + rpc/gt/count
function fake(seed = {}) {
  const T = { calibration_samples: [], calibration_markets: [], calibration_bins: [], calibration_current: [], calibration_events: [], calibration_anchors: [], ...seed };
  const pk = { calibration_samples: ['market_id', 'horizon'], calibration_markets: ['market_id'], calibration_bins: ['version'], calibration_current: ['id'], calibration_anchors: ['signal_id'] };
  const log = [];
  let seq = 0;
  const same = (t, a, b) => pk[t].every((c) => a[c] === b[c]);
  const from = (t) => {
    const q = { op: 'select', rows: null, filters: [], ord: null, rng: null, lim: null, opts: {}, head: false };
    const b = {
      insert(rows) { q.op = 'insert'; q.rows = rows; return b; },
      upsert(rows, opts) { q.op = 'upsert'; q.rows = Array.isArray(rows) ? rows : [rows]; q.opts = opts ?? {}; return b; },
      select(_c, o) { if (o?.head) q.head = true; return b; },
      delete() { q.op = 'delete'; return b; },
      eq(c, v) { q.filters.push((r) => r[c] === v); return b; },
      gt(c, v) { q.filters.push((r) => r[c] > v); return b; },
      in(c, v) { q.filters.push((r) => v.includes(r[c])); q.in = v.length; return b; },
      limit(n) { q.lim = n; return b; },
      order(c, o) { q.ord = [c, o?.ascending !== false]; return b; },
      range(a, z) { q.rng = [a, z]; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    function run() {
      log.push({ t, op: q.op, n: q.rows?.length, in: q.in });
      if (q.op === 'insert') { for (const r of q.rows) T[t].push(t === 'calibration_events' ? { ...r, seq: ++seq } : { ...r }); return { error: null }; }
      if (q.op === 'upsert') {
        for (const r of q.rows) {
          const i = T[t].findIndex((x) => same(t, x, r));
          if (i < 0) T[t].push({ ...r }); else if (!q.opts.ignoreDuplicates) T[t][i] = { ...T[t][i], ...r };
        }
        return { error: null };
      }
      if (q.op === 'delete') { T[t] = T[t].filter((r) => !q.filters.every((f) => f(r))); return { error: null }; }
      let d = T[t].filter((r) => q.filters.every((f) => f(r)));
      if (q.head) return { count: d.length, error: null };
      if (q.ord) { const [c, asc] = q.ord; d = [...d].sort((x, y) => (x[c] < y[c] ? -1 : x[c] > y[c] ? 1 : 0) * (asc ? 1 : -1)); }
      if (q.rng) d = d.slice(q.rng[0], q.rng[1] + 1);
      if (q.lim != null) d = d.slice(0, q.lim);
      return { data: d.slice(0, 1000), error: null };
    }
    return b;
  };
  const rpc = async () => ({ data: [{ category: 'sports', band: 10, horizon: 'H2', split: 'train', n: '3', k: '2', sum_price_micros: '2700000' }], error: null });
  return { from, rpc, T, log };
}

const sample = (i, horizon = 'H1') => ({
  marketId: `m${i}`, horizon, eventId: 'e', category: 'sports', band: 10, price: 0.9, priceT: 1, outcome: 1,
  closedAt: '2025-01-01T00:00:00.000Z', endDate: '2025-01-01T00:00:00.000Z', anchorDate: '2024-12-30', split: 'train',
  volume: 20000, seriesSha256: 'h', seriesFirstT: 0, seriesLastT: 1,
});

test('upsertSamples chunks at 500 and is idempotent on (market_id, horizon)', async () => {
  const c = fake();
  await upsertSamples(Array.from({ length: 1100 }, (_, i) => sample(i)), c);
  assert.deepEqual(c.log.filter((l) => l.op === 'upsert').map((l) => l.n), [500, 500, 100]);
  await upsertSamples([sample(1)], c);
  assert.equal(c.T.calibration_samples.length, 1100);
});

test('filterUnprocessed: bounded .in() chunks, returns ids without a ledger row', async () => {
  const c = fake({ calibration_markets: [{ market_id: 'm3' }, { market_id: 'm400' }] });
  const ids = Array.from({ length: 450 }, (_, i) => `m${i}`);
  const out = await filterUnprocessed(ids, c);
  assert.deepEqual(c.log.filter((l) => l.t === 'calibration_markets').map((l) => l.in), [200, 200, 50]);
  assert.equal(out.length, 448);
  assert.ok(!out.includes('m3') && !out.includes('m400'));
});

test('readAggregates coerces RPC strings to numbers', async () => {
  assert.deepEqual(await readAggregates(fake()), [{ category: 'sports', band: 10, horizon: 'H2', split: 'train', n: 3, k: 2, sumPriceMicros: 2700000 }]);
});

test('writeBins: latest after write; re-writing an older version makes it latest again; mismatch throws', async () => {
  const c = fake();
  const w = (version) => writeBins({ version, bins: [{ key: 'k', status: 'collecting' }], sampleCount: 1, marketCount: 1, watermark: null, config: {} }, c);
  await w('v1');
  await new Promise((r) => setTimeout(r, 5));
  await w('v2');
  assert.equal((await readLatestBins(c)).version, 'v2');
  await new Promise((r) => setTimeout(r, 5));
  await w('v1');
  const latest = await readLatestBins(c);
  assert.equal(latest.version, 'v1');
  assert.ok(latest.bins instanceof Map && latest.bins.has('k'));
  const c2 = fake({ calibration_bins: [{ version: 'zz', built_at: '2999-01-01T00:00:00Z', bins: [] }] });
  await assert.rejects(writeBins({ version: 'v3', bins: [], sampleCount: 0, marketCount: 0, config: {} }, c2), /expected v3/);
});

test('calibration writeScan: anchor carries bins_version; closed event carries reason', async () => {
  const c = fakeDb(); // honours the select list (readCalCurrent is a projected read)
  const s = (id, extra = {}) => ({ id, shares: 10, perShareCost: 0.9, netPerShare: 0.05, binsVersion: 'bv1', booksSha256: 'h', booksUsed: [[{ price: 0.9, size: 10 }]], ...extra });
  await writeCalScan({ next: new Map([['a', s('a')]]), diff: { opened: [s('a')], resized: [], closed: [] } }, c);
  assert.deepEqual(c.T.calibration_anchors.map((r) => [r.signal_id, r.bins_version, r.opened_seq]), [['a', 'bv1', 1]]);
  const cur = await readCalCurrent(c);
  assert.equal(cur.get('a').logged.binsVersion, 'bv1');
  await writeCalScan({ next: new Map(), diff: { opened: [], resized: [], closed: [s('a')] }, closeReasons: new Map([['a', 'bin_not_live']]) }, c);
  const closed = c.T.calibration_events.find((e) => e.kind === 'closed');
  assert.equal(closed.reason, 'bin_not_live');
  assert.equal(c.T.calibration_current.length, 0);
  assert.equal(c.T.calibration_events.find((e) => e.kind === 'opened').reason, undefined);
});

test('recordMarkets upserts on market_id', async () => {
  const c = fake();
  await recordMarkets([{ market_id: 'm1', n_samples: 0 }, { market_id: 'm1', n_samples: 2 }], c);
  assert.equal(c.T.calibration_markets.length, 1);
  assert.equal(c.T.calibration_markets[0].n_samples, 2);
});
