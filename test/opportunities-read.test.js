// test/opportunities-read.test.js — PR 1.4: the Opportunities list read (edges_list / calibration_list + loud fallback),
// the 30 s cache wrapper, and the page states (a thrown read is the error card with a ref, never "None right now").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  readOpportunitiesData,
  hydrateOpportunities,
  legAsksFromBooks,
  edgeListRowFromCurrent,
  calListRowFromCurrent,
  checkCacheEntrySize,
  CACHE_ITEM_LIMIT_BYTES,
  EDGE_LIST_COLS,
  EDGE_LIST_COLS_0023,
  openedQuery,
} from '../lib/opportunities-list-read.mjs';
import { loadOpportunities, landingState, sidebarState, MARKET_FILTERS, OPPS_ERROR_TITLE } from '../lib/opportunities-view.mjs';
import { edgeItem } from '../lib/opportunities-format.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const hex = (c) => c.repeat(16);
const NOW = Date.parse('2026-12-18T12:00:00Z');
const fresh = new Date(NOW - 20_000).toISOString();

const curEdge = (c, booksUsed) => ({
  id: hex(c),
  first_seen_at: fresh,
  updated_at: fresh,
  edge: {
    id: hex(c),
    family: 'threshold',
    eventSlug: 'btc-above',
    eventTitle: 'BTC above?',
    legs: [
      { side: 'YES', question: 'A?', slug: 'a' },
      { side: 'NO', question: 'B?', slug: 'b' },
      { side: 'NO', question: 'C?', slug: 'c' },
    ],
    booksUsed,
    shares: 10,
    perShareCost: 0.9,
    net: 3,
    netPerShare: 0.3,
    daysToResolution: 5,
    tradable: true,
    computedAt: fresh,
  },
});
const curCal = (c) => ({
  id: hex(c),
  first_seen_at: fresh,
  updated_at: fresh,
  signal: {
    id: hex(c),
    marketId: 'm',
    eventSlug: 'nba',
    side: 'NO',
    ask: 0.1,
    booksUsed: [[{ price: 0.1, size: 5 }]],
    bin: {},
    evPerShare: 0.05,
    shares: 100,
    perShareCost: 0.1,
    tradable: true,
    computedAt: fresh,
  },
});

// ── fake PostgREST client ──────────────────────────────────────────────────────────────────────────────────
function fakeClient(tables, { missing = [], throwOn = [] } = {}) {
  const calls = [];
  const client = {
    calls,
    from(table) {
      const q = { table, filters: [], order: null, cols: null };
      calls.push(q);
      const result = () => {
        if (throwOn.includes(table)) return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
        if (missing.includes(table))
          return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } };
        // the 0023 views of this file have no 0027 packed column
        if (/_list$/.test(table) && /\bpacked\b/.test(q.cols ?? ''))
          return { data: null, error: { code: '42703', message: `column ${table}.packed does not exist` } };
        let rows = (tables[table] ?? []).slice();
        for (const [op, col, v] of q.filters) {
          rows = rows.filter((r) =>
            op === 'eq' ? r[col] === v : op === 'gt' ? r[col] > v : op === 'notnull' ? r[col.split('->>')[0]]?.[col.split('->>')[1]] != null : r[col] >= v,
          );
        }
        return { data: rows, error: null };
      };
      const b = {
        select(cols) {
          q.cols = cols;
          return b;
        },
        eq(col, v) {
          q.filters.push(['eq', col, v]);
          return b;
        },
        gte(col, v) {
          q.filters.push(['gte', col, v]);
          return b;
        },
        gt(col, v) {
          q.filters.push(['gt', col, v]);
          return b;
        },
        not(col, op, v) {
          assert.ok(op === 'is' && v === null);
          q.filters.push(['notnull', col, null]);
          return b;
        },
        order(col) {
          q.order = col;
          return b;
        },
        range(from, to) {
          const r = result();
          return Promise.resolve(r.error ? r : { data: r.data.slice(from, to + 1), error: null });
        },
        limit(n) {
          const r = result();
          return Promise.resolve(r.error ? r : { data: r.data.slice(0, n), error: null });
        },
      };
      return b;
    },
    // 0027 not applied in this file's fake: every RPC is missing (test/home-read-rpcs.test.js covers the RPC path)
    rpc(name) {
      calls.push({ table: `rpc:${name}`, filters: [], order: null, cols: null });
      const r = { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name} in the schema cache` } };
      const b = { order: () => b, range: () => b, then: (res, rej) => Promise.resolve(r).then(res, rej) };
      return b;
    },
  };
  return client;
}

const books3 = [
  [
    { price: 0.41, size: 10 },
    { price: 0.42, size: 3 },
  ],
  [],
  [{ price: '0.274', size: '7' }],
];
const baseTables = (edgeListRows) => ({
  edges_list: edgeListRows,
  edges_current: [curEdge('a', books3)],
  calibration_list: [calListRowFromCurrent(curCal('b'))],
  calibration_current: [curCal('b')],
  edge_events: [
    { seq: 1, edge_id: hex('a'), kind: 'opened', at: new Date(NOW - 3_600_000).toISOString() },
    { seq: 2, edge_id: hex('a'), kind: 'opened', at: new Date(NOW - 2 * 86_400_000).toISOString() },
    { seq: 3, edge_id: hex('a'), kind: 'resized', at: fresh },
  ],
  calibration_events: [],
  calibration_bins: [],
});

test('leg_asks mapping equals the old booksUsed[i][0].price mapping on fixtures', () => {
  const fixtures = [books3, [[{ price: 0.71, size: 100 }], [{ price: 0.274, size: 100 }]], [[], []], [[{ price: 0.5, size: 1 }]]];
  for (const b of fixtures) {
    const old = edgeItem({ edge: { ...curEdge('a', b).edge, legs: b.map(() => ({ side: 'YES' })) } }).legs.map((_, i) => b?.[i]?.[0]?.price ?? null);
    const row = edgeListRowFromCurrent({ ...curEdge('a', b), edge: { ...curEdge('a', b).edge, legs: b.map(() => ({ side: 'YES' })) } });
    assert.deepEqual(row.leg_asks, old);
    assert.deepEqual(
      edgeItem(row).legs.map((l) => l.ask),
      old,
    );
    assert.equal('booksUsed' in row.edge, false);
  }
  assert.equal(legAsksFromBooks(undefined), null);
  // a list row with no leg_asks (null: a non-array booksUsed in SQL) gives null asks, never a crash
  assert.deepEqual(
    edgeItem({ ...edgeListRowFromCurrent(curEdge('a', books3)), leg_asks: null }).legs.map((l) => l.ask),
    [null, null, null],
  );
});

test('list read: views, no booksUsed column, opened counts on the 0023 partial-index shape, JSON-safe', async () => {
  const client = fakeClient(baseTables([edgeListRowFromCurrent(curEdge('a', books3))]));
  const logs = [];
  const d = await readOpportunitiesData(client, { now: () => NOW, log: (...a) => logs.push(a.join(' ')) });
  assert.equal(d.source, 'fallback'); // 0027 (RPCs, packed column) is missing here; the 0023 views are not
  assert.deepEqual(logs.map((m) => m.match(/^OPPORTUNITIES FALLBACK: (rpc \w+|\w+\.packed) missing/)?.[1]).sort(), [
    'calibration_list.packed',
    'edges_list.packed',
    'rpc calibration_bins_summary',
    'rpc opened_counts',
  ]);
  assert.ok(client.calls.some((q) => q.table === 'edges_list' && q.cols === EDGE_LIST_COLS));
  assert.ok(client.calls.some((q) => q.table === 'edges_list' && q.cols === EDGE_LIST_COLS_0023));
  // the current tables only for 0028's absent ids (id + absent_scans where absent_scans > 0) and 6.4's flagged ids
  // (resolution present), never the payloads
  assert.ok(
    client.calls
      .filter((q) => q.table === 'edges_current' || q.table === 'calibration_current')
      .every(
        (q) =>
          (q.cols === 'id, absent_scans' && q.filters.length === 1 && q.filters[0][0] === 'gt') ||
          (/^id, resolution:(edge|signal)->resolution(, legs:edge->legs)?$/.test(q.cols) && q.filters.length === 1 && q.filters[0][0] === 'notnull'),
      ),
  );
  assert.deepEqual(d.edgeRows[0].leg_asks, [0.41, null, '0.274']);
  assert.deepEqual(d.openedEdges, [[hex('a'), 1]]); // only kind=opened within 24 h
  const opened = client.calls.find((q) => q.table === 'edge_events' && q.filters.length);
  assert.deepEqual(
    opened.filters.map(([op, col]) => `${op}:${col}`),
    ['eq:kind', 'gte:at'],
  );
  assert.deepEqual(opened.filters[0], ['eq', 'kind', 'opened']); // the partial index predicate, literally
  assert.equal(opened.order, 'seq');
  assert.deepEqual(JSON.parse(JSON.stringify(d)), d, 'survives the data cache (JSON) unchanged');
  const h = hydrateOpportunities(JSON.parse(JSON.stringify(d)));
  assert.equal(h.openedEdges.get(hex('a')), 1);
  assert.ok(h.openedCal instanceof Map);
});

test('openedQuery: kind = opened and at >= since, ordered by seq', () => {
  const client = fakeClient({});
  openedQuery(client, 'calibration_events', 'signal_id', '2026-12-17T12:00:00.000Z')(0, 999);
  const q = client.calls[0];
  assert.equal(q.table, 'calibration_events');
  assert.equal(q.cols, 'seq, signal_id');
  assert.deepEqual(q.filters, [
    ['eq', 'kind', 'opened'],
    ['gte', 'at', '2026-12-17T12:00:00.000Z'],
  ]);
});

test('missing views (0023 not applied) fall back to the old tables, loudly, with the same rows', async () => {
  const listed = await readOpportunitiesData(fakeClient(baseTables([edgeListRowFromCurrent(curEdge('a', books3))])), { now: () => NOW, log: () => {} });
  const logs = [];
  const fb = await readOpportunitiesData(fakeClient(baseTables([]), { missing: ['edges_list', 'calibration_list'] }), {
    now: () => NOW,
    log: (m) => logs.push(m),
  });
  assert.equal(fb.source, 'fallback');
  const viewLogs = logs.filter((m) => /^OPPORTUNITIES FALLBACK: view /.test(m));
  assert.equal(viewLogs.length, 2);
  assert.ok(viewLogs.every((m) => /^OPPORTUNITIES FALLBACK: view \w+ missing/.test(m) && /0023/.test(m)));
  assert.equal(logs.length, 4); // + the two missing RPCs (0027); no packed step: the views themselves are missing
  assert.deepEqual(fb.edgeRows, listed.edgeRows);
  assert.deepEqual(fb.calRows, listed.calRows);
  assert.equal('booksUsed' in fb.calRows[0].signal, false);
});

test('a real DB error throws (no degrade); calibration tables missing degrade to no signals', async () => {
  await assert.rejects(readOpportunitiesData(fakeClient(baseTables([]), { throwOn: ['edges_list'] }), { now: () => NOW, log: () => {} }), /statement timeout/);
  const d = await readOpportunitiesData(
    fakeClient(baseTables([]), { missing: ['calibration_list', 'calibration_current', 'calibration_events', 'calibration_bins'] }),
    { now: () => NOW, log: () => {} },
  );
  assert.deepEqual(d.calRows, []);
  assert.equal(d.bins, null);
});

test('a thrown read is the error state with a ref on every page, never "None right now"', async () => {
  const throwing = async () => {
    throw new Error('canceling statement due to statement timeout');
  };
  const logged = [];
  const res = await loadOpportunities(throwing, {
    filters: MARKET_FILTERS,
    context: 'test',
    onError: (e, ctx) => {
      logged.push([ctx, e.message]);
      return { ref: 'abcd1234', userMessage: 'internal' };
    },
  });
  assert.deepEqual(res, { ok: false, ref: 'abcd1234' });
  assert.deepEqual(logged, [['test', 'canceling statement due to statement timeout']]);
  assert.deepEqual(landingState(res), { state: 'error', ref: 'abcd1234' });
  assert.deepEqual(sidebarState(res, 'btc-above'), { state: 'error', ref: 'abcd1234' });
  // the default onError is the real safeError: an 8-hex ref, the raw text only in the log
  const quiet = console.error;
  console.error = () => {};
  try {
    const r2 = await loadOpportunities(throwing, { context: 'test' });
    assert.match(r2.ref, /^[0-9a-f]{8}$/);
    assert.ok(!JSON.stringify(r2).includes('statement timeout'));
  } finally {
    console.error = quiet;
  }
  assert.equal(OPPS_ERROR_TITLE, 'Couldn’t load opportunities');
});

test('an empty read is the empty state; a read with items lists them (landing and sidebar filter the same list)', async () => {
  const empty = await loadOpportunities(async () => ({ edgeRows: [], calRows: [], openedEdges: new Map(), openedCal: new Map() }), {
    filters: MARKET_FILTERS,
    context: 't',
    nowMs: NOW,
  });
  assert.deepEqual(landingState(empty), { state: 'empty' });
  assert.deepEqual(sidebarState(empty, 'btc-above'), { state: 'empty' });
  const full = await loadOpportunities(
    async () => hydrateOpportunities({ edgeRows: [edgeListRowFromCurrent(curEdge('a', books3))], calRows: [], openedEdges: [], openedCal: [] }),
    { filters: MARKET_FILTERS, context: 't', nowMs: NOW },
  );
  assert.deepEqual(landingState(full), { state: 'list', markets: [{ slug: 'btc-above', title: 'BTC above?', n: 1 }] });
  assert.equal(sidebarState(full, 'btc-above').items.length, 1);
  assert.deepEqual(sidebarState(full, 'other-event'), { state: 'empty' });
});

test('cache entry size: measured as Next does (double-encoded) and loud near / over the 2 MiB limit', () => {
  const logs = [];
  assert.ok(checkCacheEntrySize({ a: 'x'.repeat(1000) }, (m) => logs.push(m)) < 1100);
  assert.deepEqual(logs, []);
  checkCacheEntrySize({ a: '"'.repeat(CACHE_ITEM_LIMIT_BYTES / 2 + 10) }, (m) => logs.push(m)); // quotes double when re-encoded
  assert.equal(logs.length, 1);
  assert.match(logs[0], /OVER the 2097152-byte data-cache limit: NOT CACHED/);
});

test('cache wrapper: unstable_cache, key opps-v1, 30 s, one cached list for home, landing and sidebar', () => {
  const src = read('lib/opportunities-read.mjs');
  assert.match(src, /^import 'server-only';/m);
  assert.match(src, /import \{ unstable_cache \} from 'next\/cache';/);
  assert.match(src, /export const OPPS_CACHE_KEY = 'opps-v1';/);
  assert.match(src, /export const OPPS_REVALIDATE_S = 30;/);
  assert.match(src, /\[OPPS_CACHE_KEY\],\s*\{ revalidate: OPPS_REVALIDATE_S, tags: \[OPPS_TAG\] \}/);
  assert.match(src, /checkCacheEntrySize\(d\)/);
  assert.match(src, /return hydrateOpportunities\(await cachedList\(\)\);/);
  assert.doesNotMatch(src, /from\('edges_current'\)/, 'the list never reads edges_current directly');
  for (const page of ['app/(app)/page.tsx', 'app/(app)/markets/page.tsx', 'lib/market-opps.ts']) {
    const p = read(page);
    assert.match(p, /loadOpportunities\(readOpportunities,/, `${page} reads through the cached list`);
    assert.doesNotMatch(p, /catch \{/, `${page} swallows no error`);
    assert.doesNotMatch(p, /supabase|\.from\(/, `${page} has no second query path`);
  }
  // the error rendering: the home page itself; the market sidebar and landing in their view (PR 5.0, gallery)
  const errorState = /<ErrorState title=\{OPPS_ERROR_TITLE\} errorRef=\{/g;
  assert.match(read('app/(app)/page.tsx'), errorState, 'home renders ErrorState on a read error');
  const views = read('components/opportunities/MarketOpportunities.tsx');
  assert.equal(views.match(errorState)?.length, 2, 'sidebar and landing each render ErrorState on a read error');
  assert.doesNotMatch(views, /catch \{|supabase|\.from\(/);
  // PR 5.4: one market view for /markets and /watchlist; its sidebar reads through lib/market-opps.ts
  assert.match(read('lib/market-opps.ts'), /sidebarState\(await loadOpportunities\(readOpportunities, \{ filters: MARKET_FILTERS/);
  assert.match(read('components/market/MarketPage.tsx'), /loadMarketOpps\(id\)/);
  assert.match(
    read('app/(app)/markets/page.tsx'),
    /<MarketsLanding st=\{landingState\(await loadOpportunities\(readOpportunities, \{ filters: MARKET_FILTERS, context: 'markets landing' \}\)\)\} \/>/,
  );
});
