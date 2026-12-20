// PR 3.6 (CQ P2-6): lib/detail-data.mjs assembles the market detail page with injected deps; MarketDetailView.tsx only
// renders. These pin the degradation rules the component used to own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadDetailData, membershipOf, chartKindOf } from '../lib/detail-data.mjs';

const REC = (kind, extra = {}) => ({ snapshot: { derived: { kind, ...extra } } });
function deps(o = {}) {
  const calls = { kicked: [], logged: [], edges: 0 };
  return {
    calls,
    d: {
      serve: async () => ({ status: 200, body: { record: REC('binary'), lifecycle_state: 'OPEN' } }),
      readHistoryLean: async () => [],
      readBackfillStatus: async () => 'done',
      needsBackfill: (s) => s == null || s === 'failed',
      scheduleBackfill: (id) => calls.kicked.push(id),
      readDeadlineEdgesForEvent: async () => {
        calls.edges++;
        return [{ id: 'e1', legIds: ['a'] }];
      },
      readWatch: async () => ({ orgs: [{ id: 'o1', name: 'Org' }], visible: [] }),
      log: { error: (...a) => calls.logged.push(String(a[0])) },
      ...o,
    },
  };
}

test('serve failure: >= 500 or no message → an error ref (logged, never printed); 4xx → the caller-safe copy', async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const a = await loadDetailData('m', deps({ serve: async () => ({ status: 502, body: { error: 'raw upstream text' } }) }).d);
    assert.equal(a.ok, false);
    assert.equal(a.status, 502);
    assert.match(a.errorRef, /\S/);
    assert.equal(a.message, undefined);
    const b = await loadDetailData('m', deps({ serve: async () => ({ status: 200, body: {} }) }).d);
    assert.equal(b.ok, false);
    assert.ok(b.errorRef);
  } finally {
    console.error = quiet;
  }
  const c = await loadDetailData('m', deps({ serve: async () => ({ status: 422, body: { error: 'not a supported market' } }) }).d);
  assert.deepEqual(c, { ok: false, status: 422, message: 'not a supported market' });
});

test('backfill: kicked only for a never-backfilled / failed market and only when the reads succeeded', async () => {
  let x = deps({ readBackfillStatus: async () => null });
  await loadDetailData('m', x.d);
  assert.deepEqual(x.calls.kicked, ['m']);
  x = deps({ readBackfillStatus: async () => 'done' });
  await loadDetailData('m', x.d);
  assert.deepEqual(x.calls.kicked, []);
  x = deps({
    readBackfillStatus: async () => {
      throw new Error('down');
    },
  });
  const r = await loadDetailData('m', x.d);
  assert.deepEqual(x.calls.kicked, []);
  assert.equal(r.hist.readError, true);
  assert.deepEqual(x.calls.logged, ['[detail] backfill-status read failed for m:']);
});

test('deadline_cdf: edges read only with order breaks; a lookup failure degrades to none; read error → no movement', async () => {
  let x = deps({ serve: async () => ({ status: 200, body: { record: REC('deadline_cdf', { order_breaks: [{}] }) } }) });
  let r = await loadDetailData('m', x.d);
  assert.equal(x.calls.edges, 1);
  assert.deepEqual(r.timingEdges, [{ id: 'e1', legIds: ['a'] }]);
  assert.ok(r.legMovement);
  x = deps({ serve: async () => ({ status: 200, body: { record: REC('deadline_cdf', { order_breaks: [] }) } }) });
  r = await loadDetailData('m', x.d);
  assert.equal(x.calls.edges, 0);
  assert.deepEqual(r.timingEdges, []);
  x = deps({
    serve: async () => ({ status: 200, body: { record: REC('deadline_cdf', { order_breaks: [{}] }) } }),
    readDeadlineEdgesForEvent: async () => {
      throw new Error('x');
    },
    readHistoryLean: async () => {
      throw new Error('y');
    },
  });
  r = await loadDetailData('m', x.d);
  assert.deepEqual(r.timingEdges, []);
  assert.equal(r.legMovement, null);
});

test('watch: membership + remount key; a read failure degrades to no control', async () => {
  const { membership, key } = membershipOf('m', [
    { market_id: 'm', scope: 'personal', org_id: null },
    { market_id: 'm', scope: 'org', org_id: 'o2' },
    { market_id: 'm', scope: 'org', org_id: 'o1' },
    { market_id: 'm', scope: 'org', org_id: 'o1' },
    { market_id: 'z', scope: 'personal', org_id: null },
  ]);
  assert.deepEqual(membership, { personal: true, orgIds: ['o2', 'o1'] });
  assert.equal(key, 'm|p|o1,o2');
  assert.equal(membershipOf('m', null).key, 'm|-|');
  const r = await loadDetailData('m', deps().d);
  assert.deepEqual(r.watch, { orgs: [{ id: 'o1', name: 'Org' }], membership: { personal: false, orgIds: [] }, key: 'm|-|' });
  const x = deps({
    readWatch: async () => {
      throw new Error('rls');
    },
  });
  assert.equal((await loadDetailData('m', x.d)).watch, null);
});

test('chartKindOf: the four stamped kinds, else ladder', () => {
  for (const k of ['binary', 'categorical', 'deadline_cdf', 'directional_touch']) assert.equal(chartKindOf(REC(k)), k);
  assert.equal(chartKindOf(REC(undefined)), 'ladder');
  assert.equal(chartKindOf(null), 'ladder');
});

test('the market view renders only: no serve, history, backfill, Supabase or watchlist reads of its own', () => {
  // PR 5.4: the data boundary moved to components/market/MarketPage.tsx (one view for /markets and /watchlist)
  const code = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, ''); // code only, not the comments that explain where things moved
  for (const f of ['components/zones/MarketDetailView.tsx', 'components/market/MarketView.tsx', 'components/market/MarketPage.tsx']) {
    for (const re of [/serveMarket/, /readHistory/, /triggerBackfill/, /createClient/, /listVisible/, /derive[A-Z]\w*\(/, /safeError/, /after\(/]) {
      assert.doesNotMatch(code(f), re, f);
    }
  }
  assert.match(code('components/market/MarketPage.tsx'), /loadDetailData\(id, DETAIL_DEPS\)/);
  assert.doesNotMatch(code('components/zones/MarketDetailView.tsx'), /loadDetailData/);
});
