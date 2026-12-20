// test/calibration-refresh-run.test.js — history refresh runner with fake deps (no network, no env).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCalibrationRefresh } from '../lib/calibration-refresh-run.mjs';
import { isNonSessionApiPath } from '../lib/cron-route-status.mjs';

const T0 = Date.parse('2026-12-02T03:30:00Z');
const day = (iso) => Date.parse(`${iso}T00:00:05Z`) / 1000;
const hist = () => ['2025-03-01', '2025-03-24', '2025-03-29'].map((d, i) => ({ t: day(d), p: 0.6 + i * 0.1 }));
const mkt = (id, extra = {}) => ({
  id, outcomes: '["Yes", "No"]', outcomePrices: '["1", "0"]', closedTime: '2025-03-31 18:00:51+00',
  endDate: '2025-03-31T12:00:00Z', volumeNum: 25000, clobTokenIds: `["y${id}", "n${id}"]`, ...extra,
});
const ev = (id, markets, tags = ['Politics']) => ({ id, closedTime: '2025-03-31T18:00:51Z', tags, markets });

function mk({ events = [ev('e1', [mkt('a'), mkt('b')])], processed = [], historyImpl, clock } = {}) {
  const calls = { history: [], upserts: [], ledger: [], bins: [], order: [], logs: [] };
  const ledgerIds = new Set(processed);
  const store = {
    filterUnprocessed: async (ids) => ids.filter((id) => !ledgerIds.has(id)),
    upsertSamples: async (s) => { calls.upserts.push(s); calls.order.push('samples'); },
    recordMarkets: async (rows) => { calls.ledger.push(...rows); rows.forEach((r) => ledgerIds.add(r.market_id)); calls.order.push('ledger'); },
    readAggregates: async () => [],
    readCounts: async () => ({ samples: 0, marketsWithSamples: 0, source: 'rpc' }),
    writeBins: async (b) => { calls.bins.push(b); },
  };
  const deps = {
    ingest: {
      walkResolvedMarkets: async ({ source, onEvent }) => { for (const e of (source === 'openEvents' ? [] : events)) await onEvent(e); return {}; },
      getPriceHistory: historyImpl ?? (async (tok) => { calls.history.push(tok); return hist(); }),
    },
    store, log: (...a) => calls.logs.push(a),
  };
  return { deps, calls, store, opts: { walks: [{ source: 'closedEvents' }, { source: 'openEvents' }], budgetMs: 60_000, clock: clock ?? (() => T0) } };
}

test('complete run: samples then ledger, bins rebuilt, watermark = run start', async () => {
  const { deps, calls, opts } = mk();
  const r = await runCalibrationRefresh(deps, opts);
  assert.equal(r.status, 'complete');
  assert.equal(r.eligible, 2); assert.equal(r.sampled, 2); assert.equal(r.samples, 6);
  assert.deepEqual(calls.order, ['samples', 'ledger']);
  assert.equal(calls.bins.length, 1);
  assert.equal(calls.bins[0].watermark, '2026-12-02T03:30:00.000Z');
  assert.equal(calls.ledger[0].category, 'politics');
  assert.deepEqual(calls.ledger[0].tags, ['Politics']);
  assert.equal(r.bins, undefined);
});

test('already-processed ids cost no history call; zero-sample market is recorded and skipped next run', async () => {
  const noAnchor = mkt('z', { endDate: '2025-06-30T12:00:00Z', closedTime: '2025-06-30 18:00:00+00' }); // history has no anchor days
  const { deps, calls, opts } = mk({ events: [ev('e', [mkt('a'), noAnchor])], processed: ['a'] });
  let r = await runCalibrationRefresh(deps, opts);
  assert.deepEqual(calls.history, ['yz']);
  assert.equal(r.alreadyProcessed, 1);
  assert.deepEqual(calls.ledger.map((l) => [l.market_id, l.n_samples, l.no_sample_reason]), [['z', 0, 'no_anchor_price']]);
  calls.history.length = 0;
  r = await runCalibrationRefresh(deps, opts);
  assert.deepEqual(calls.history, []);
  assert.equal(r.alreadyProcessed, 2);
});

test('history error is counted, not recorded, run continues; >5% of >=50 fetches aborts without bins', async () => {
  let { deps, calls, opts } = mk({ events: [ev('e', [mkt('a'), mkt('b')])], historyImpl: async (t) => { if (t === 'ya') throw new Error('500'); return hist(); } });
  let r = await runCalibrationRefresh(deps, opts);
  assert.equal(r.status, 'complete'); assert.equal(r.excluded.history_error, 1);
  assert.deepEqual(calls.ledger.map((l) => l.market_id), ['b']);
  const many = Array.from({ length: 100 }, (_, i) => mkt(`m${i}`));
  let n = 0;
  ({ deps, calls, opts } = mk({ events: [ev('e', many)], historyImpl: async () => { n++; if (n % 10 === 0) throw new Error('429'); return hist(); } }));
  r = await runCalibrationRefresh(deps, { ...opts, concurrency: 1 });
  assert.equal(r.status, 'aborted'); assert.match(r.reason, /history_error rate/);
  assert.equal(calls.bins.length, 0);
});

test('budget exceeded -> partial: written samples kept, bins rebuilt, watermark not advanced', async () => {
  let t = T0;
  const { deps, calls, opts } = mk({ events: [ev('e', [mkt('a'), mkt('b'), mkt('c')])], historyImpl: async () => { t += 40_000; return hist(); }, clock: () => t });
  const r = await runCalibrationRefresh(deps, { ...opts, concurrency: 1, watermark: '2026-11-01T00:00:00.000Z' });
  assert.equal(r.status, 'partial');
  assert.ok(r.fetched >= 1 && r.fetched < 3);
  assert.equal(calls.bins.length, 1);
  assert.equal(calls.bins[0].watermark, '2026-11-01T00:00:00.000Z');
});

test('dedupe across walks; ineligible counted; unmapped tags counted', async () => {
  const e = ev('e', [mkt('a'), mkt('n', { outcomes: '["A", "B"]' })], ['Weather']);
  const { deps, calls, opts } = mk({ events: [e, e] });
  const r = await runCalibrationRefresh(deps, opts);
  assert.equal(calls.history.length, 1);
  assert.equal(r.excluded.not_yes_no, 1);
  assert.deepEqual(r.unmappedTags, { Weather: 2 });
  assert.equal(calls.ledger[0].category, 'other');
});

test('dry run writes only to the sink and builds bins from it', async () => {
  const { deps, calls, store, opts } = mk();
  for (const k of Object.keys(store)) store[k] = async () => { throw new Error(`store.${k} called in dry run`); };
  const written = [];
  const sink = { has: () => false, write: async (x) => written.push(x), samples: () => written.flatMap((w) => w.samples) };
  const r = await runCalibrationRefresh(deps, { ...opts, dryRun: true, sink });
  assert.equal(r.status, 'complete');
  assert.equal(written.flatMap((w) => w.samples).length, 6);
  assert.equal(r.bins.length, 360); // calibration v2: 6 × 20 bands × 3
  assert.equal(r.binsMethod, 'v2');
  assert.equal(r.statusMode, 'baseline');
  assert.equal(calls.bins.length, 0);
});

test('calibration refresh cron path is exempt from session auth (exact match)', () => {
  assert.equal(isNonSessionApiPath('/api/calibration-refresh'), true);
  assert.equal(isNonSessionApiPath('/api/calibration-refreshx'), false);
});

test('history errors keep the old watermark (an errored market must be walked again)', async () => {
  const { deps, calls, opts } = mk({ events: [ev('e', [mkt('a'), mkt('b')])], historyImpl: async (t) => { if (t === 'ya') throw new Error('429'); return hist(); } });
  const r = await runCalibrationRefresh(deps, { ...opts, watermark: '2026-11-01T00:00:00.000Z' });
  assert.equal(r.status, 'complete');
  assert.equal(calls.bins[0].watermark, '2026-11-01T00:00:00.000Z');
});

test('budget is enforced while walking: already-processed markets cannot run the walk past the budget', async () => {
  let t = T0;
  const events = Array.from({ length: 10 }, (_, i) => ev(`e${i}`, [mkt(`m${i}`)]));
  const { deps, calls, opts } = mk({ events, processed: events.map((_, i) => `m${i}`), clock: () => (t += 20_000) });
  let walked = 0;
  const inner = deps.ingest.walkResolvedMarkets;
  deps.ingest.walkResolvedMarkets = async (a) => inner({ ...a, onEvent: async (e) => { walked++; await a.onEvent(e); } });
  const r = await runCalibrationRefresh(deps, opts);
  assert.equal(r.status, 'partial');
  assert.ok(walked < 10);
  assert.equal(calls.bins.length, 1);
});

test('a sub-range run (advanceWatermark false) never moves the watermark', async () => {
  const { deps, calls, opts } = mk();
  await runCalibrationRefresh(deps, { ...opts, advanceWatermark: false, watermark: null });
  assert.equal(calls.bins[0].watermark, null);
});

test('bins counts come from store.readCounts (the 0023 RPC path) and its source is reported', async () => {
  const { deps, calls, store, opts } = mk();
  store.readCounts = async () => ({ samples: 11, marketsWithSamples: 4, source: 'exact_count_fallback' });
  const r = await runCalibrationRefresh(deps, opts);
  assert.equal(calls.bins[0].sampleCount, 11); assert.equal(calls.bins[0].marketCount, 4);
  assert.equal(r.storedSamples, 11); assert.equal(r.countsSource, 'exact_count_fallback');
});
