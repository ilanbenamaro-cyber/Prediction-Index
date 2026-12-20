// test/calibration-staleness.test.js — PR 1.6 (DQ P0-4): the calibration age gate, the stale-bins suppression in the
// universe + scan, binsBuiltAt on signals (omit-when-absent), the "bins as of" format, and the calibration_counts()
// RPC with its loud fallback. Hermetic: fake clients and an injected clock only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCalibrationAge, binsAreStale, GATE_MAX_AGE_H, SUPPRESS_AGE_H } from '../lib/calibration-age.mjs';
import { readCalibrationCounts, RPC_MISSING_CODES } from '../lib/calibration-store.mjs';
import { runUniverseRefresh } from '../lib/universe-run.mjs';
import { encodeUniverse, decodeUniverse } from '../lib/universe-codec.mjs';
import { runScan, CAL_CLOSE_REASONS } from '../lib/scan-run.mjs';
import { detectCalibration } from '../core/calibration/signal.js';
import { validateSignal, SIGNAL_SCHEMA_VERSION } from '../core/calibration/validate.js';
import { checkUniverseCal } from '../lib/verify-calibration-checks.mjs';
import { fmtBinsAsOf } from '../lib/calibration-format.mjs';
import { ratingConfigOf } from '../core/calibration/category.js';

const H = 3_600_000;
const NOW = Date.parse('2026-12-18T12:00:00Z');
const ago = (h) => new Date(NOW - h * H).toISOString();

// ── age gate (verify-calibration + R16 share it) ──
test('age gate: 30 h limit; 29 h passes, 31 h fails, for bins built_at AND ledger processed_at independently', () => {
  assert.equal(GATE_MAX_AGE_H, 30);
  assert.deepEqual(checkCalibrationAge({ binsBuiltAt: ago(29), newestProcessedAt: ago(29), now: NOW }).failures, []);
  const bins = checkCalibrationAge({ binsBuiltAt: ago(31), newestProcessedAt: ago(29), now: NOW });
  assert.equal(bins.failures.length, 1);
  assert.match(bins.failures[0], /latest bins .* 31\.0 h old/);
  const ledger = checkCalibrationAge({ binsBuiltAt: ago(29), newestProcessedAt: ago(31), now: NOW });
  assert.equal(ledger.failures.length, 1);
  assert.match(ledger.failures[0], /processed_at .* 31\.0 h old/);
  assert.equal(checkCalibrationAge({ binsBuiltAt: ago(31), newestProcessedAt: ago(31), now: NOW }).failures.length, 2);
});

test('age gate: a missing or unparseable timestamp is a failure (fail loud), never a pass', () => {
  assert.equal(checkCalibrationAge({ binsBuiltAt: null, newestProcessedAt: ago(1), now: NOW }).failures.length, 1);
  assert.equal(checkCalibrationAge({ binsBuiltAt: ago(1), newestProcessedAt: undefined, now: NOW }).failures.length, 1);
  assert.equal(checkCalibrationAge({ binsBuiltAt: 'not a date', newestProcessedAt: ago(1), now: NOW }).failures.length, 1);
});

test('binsAreStale: 48 h suppression limit; 47 h fresh, 49 h stale, absent stale', () => {
  assert.equal(SUPPRESS_AGE_H, 48);
  assert.equal(binsAreStale(ago(47), NOW), false);
  assert.equal(binsAreStale(ago(49), NOW), true);
  assert.equal(binsAreStale(null, NOW), true);
});

// ── universe suppression ──
const END = new Date(NOW + 7 * 86_400_000).toISOString(); // H2
const LIVE_BIN = { key: 'sports|10|H2', status: 'live', n: 500, k: 475, rate: 0.95, lo: 0.93, hi: 0.966, meanPrice: 0.905, direction: 'over' };
const mkt = (id) => ({
  id,
  question: `Q${id}`,
  endDate: END,
  outcomes: '["Yes", "No"]',
  volumeNum: 50_000,
  clobTokenIds: [`y${id}`, `n${id}`],
  bestAsk: 0.9,
  bestBid: 0.89,
  feesEnabled: true,
  feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true },
});
const structEvent = {
  id: 'board',
  negRisk: true,
  tags: [],
  markets: ['a', 'b'].map((x) => ({
    id: x,
    question: `Will ${x} win?`,
    description: 'd',
    resolutionSource: 's',
    active: true,
    closed: false,
    acceptingOrders: true,
    endDate: END,
    outcomes: '["Yes","No"]',
    clobTokenIds: [`y${x}`, `n${x}`],
    feesEnabled: false,
  })),
};
function universeRun(builtAt) {
  const writes = [],
    logs = [];
  const bins = { version: 'bv1', ...(builtAt === undefined ? {} : { builtAt }), bins: new Map([[LIVE_BIN.key, LIVE_BIN]]) };
  const deps = {
    ingest: { listUniverse: async () => [structEvent, { id: 'single', tags: ['Sports'], markets: [mkt('s1')] }] },
    store: {
      writeUniverse: async (x) => {
        writes.push(x);
        return {};
      },
      readLatestBins: async () => bins,
    },
    log: (...a) => logs.push(a),
  };
  return runUniverseRefresh(deps, { budgetMs: 10_000, clock: () => NOW, calReserveMs: 0 }).then((r) => ({ r, dec: decodeUniverse(writes[0]), logs }));
}

test('universe: bins 47 h old -> cal stored with binsBuiltAt; no calSuppressed', async () => {
  const { r, dec } = await universeRun(ago(47));
  assert.equal(r.calibration, 'complete');
  assert.equal(dec.cal.binsVersion, 'bv1');
  assert.equal(dec.cal.binsBuiltAt, ago(47));
  assert.equal(dec.cal.candidates.length, 1);
  assert.equal(dec.calSuppressed, undefined);
});

test('universe: bins 49 h old -> NO cal, calSuppressed bins_stale, loud log, universe still written', async () => {
  const { r, dec, logs } = await universeRun(ago(49));
  assert.equal(r.status, 'complete');
  assert.equal(r.calibration, 'bins_stale');
  assert.equal(r.calCandidates, 0);
  assert.equal(dec.cal, undefined);
  assert.deepEqual(dec.calSuppressed, { reason: 'bins_stale', binsVersion: 'bv1', binsBuiltAt: ago(49) });
  assert.equal(dec.structures.length, 1);
  assert.ok(logs.some((l) => /CALIBRATION SUPPRESSED/.test(l[0])));
});

test('universe: bins with no builtAt are treated as stale (cannot prove fresh)', async () => {
  const { r, dec } = await universeRun(undefined);
  assert.equal(r.calibration, 'bins_stale');
  assert.deepEqual(dec.calSuppressed, { reason: 'bins_stale', binsVersion: 'bv1' });
});

test('codec: calSuppressed round-trips, is exclusive with cal, and absent leaves the version unchanged', () => {
  const base = { structures: [{ family: 'exclusive', eventId: 'e', legs: [] }], feeSchedules: [], events: 2 };
  assert.equal(encodeUniverse({ ...base, calSuppressed: null }).version, encodeUniverse(base).version);
  const sup = { reason: 'bins_stale', binsVersion: 'v', binsBuiltAt: ago(50) };
  assert.deepEqual(decodeUniverse(encodeUniverse({ ...base, calSuppressed: sup })).calSuppressed, sup);
  assert.throws(() => encodeUniverse({ ...base, cal: { binsVersion: 'v', liveBins: {}, candidates: [] }, calSuppressed: sup }), /exclusive/);
});

test('verify-calibration: a suppressed universe is a note, not a failure', () => {
  const r = checkUniverseCal(null, null, { reason: 'bins_stale', binsVersion: 'v', binsBuiltAt: ago(50) });
  assert.deepEqual(r.failures, []);
  assert.match(r.notes[0], /SUPPRESSED \(bins_stale\)/);
});

// ── scan: suppressed universe closes every open signal with bins_stale ──
function scanDeps(u, prevCal) {
  const calls = { calWrite: [], logs: [] };
  const deps = {
    ingest: { getBooks: async () => new Map() },
    store: {
      readUniverse: async () => u,
      readCurrent: async () => new Map(),
      writeScan: async () => {},
      readCalCurrent: async () => prevCal,
      writeCalScan: async (x) => {
        calls.calWrite.push(x);
      },
    },
    log: (...a) => calls.logs.push(a),
  };
  return { deps, calls };
}
const sig = (id) => ({ id, binKey: 'sports|10|H2', binsVersion: 'bv1', shares: 10, netPerShare: 0.05 });
const baseU = { structures: [], feeSchedules: [], refreshedAt: new Date(NOW - 60_000).toISOString() };

test('scan: calSuppressed bins_stale -> every open signal closed with reason bins_stale; none opened', async () => {
  const prev = new Map(['a', 'b'].map((id) => [id, { edge: sig(id), logged: sig(id) }]));
  const { deps, calls } = scanDeps({ ...baseU, calSuppressed: { reason: 'bins_stale', binsVersion: 'bv1', binsBuiltAt: ago(200) } }, prev);
  const r = await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => NOW });
  assert.equal(r.status, 'complete');
  assert.equal(r.calibration, 'bins_stale');
  assert.equal(r.calClosed, 2);
  assert.equal(calls.calWrite.length, 1);
  const w = calls.calWrite[0];
  assert.equal(w.next.size, 0);
  assert.deepEqual(w.diff.opened, []);
  assert.deepEqual(w.diff.closed.map((s) => s.id).sort(), ['a', 'b']);
  assert.deepEqual([...w.closeReasons.values()], ['bins_stale', 'bins_stale']);
  assert.ok(CAL_CLOSE_REASONS.includes('bins_stale'));
});

test('scan: calSuppressed with nothing open writes nothing; plain no-cal universe stays no_bins (closes nothing)', async () => {
  let { deps, calls } = scanDeps({ ...baseU, calSuppressed: { reason: 'bins_stale', binsVersion: 'bv1' } }, new Map());
  let r = await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => NOW });
  assert.equal(r.calibration, 'bins_stale');
  assert.equal(r.calClosed, 0);
  assert.equal(calls.calWrite.length, 0);
  ({ deps, calls } = scanDeps(baseU, new Map([['a', { edge: sig('a'), logged: sig('a') }]])));
  r = await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => NOW });
  assert.equal(r.calibration, 'no_bins');
  assert.equal(calls.calWrite.length, 0);
});

// ── binsBuiltAt on signals ──
const cand = {
  marketId: 's1',
  eventId: 'single',
  question: 'Qs1',
  endDate: END,
  category: 'sports',
  volume: 50_000,
  outcomes: '["Yes", "No"]',
  yesToken: 'ys1',
  noToken: 'ns1',
  fee: 0,
};
const books = new Map([['ys1', { asks: [{ price: '0.9', size: '100' }] }]]);
const detect = (extra) =>
  detectCalibration(
    cand,
    books,
    {
      liveBins: { [LIVE_BIN.key]: LIVE_BIN },
      binsVersion: 'bv1',
      now: NOW,
      feeFnOf: () => (p) => 0.05 * p * (1 - p),
      ...extra,
    },
    ratingConfigOf(null),
  ); // v1 bins

test('binsBuiltAt: stamped when known, key omitted when absent; both validate; schema 1.3.0 (PR 4.2 fee models + band 0..19)', () => {
  assert.equal(SIGNAL_SCHEMA_VERSION, '1.4.0'); // 1.4.0: PR 6.4 optional resolution (additive)
  const [withIt] = detect({ binsBuiltAt: ago(5) });
  assert.equal(withIt.binsBuiltAt, ago(5));
  assert.deepEqual(validateSignal(withIt), { ok: true });
  for (const v of [undefined, null, '']) {
    const [without] = detect({ binsBuiltAt: v });
    assert.equal('binsBuiltAt' in without, false, String(v));
    assert.deepEqual(validateSignal(without), { ok: true });
  }
  assert.equal(validateSignal({ ...withIt, binsBuiltAt: 7 }).ok, false);
});

test('scan stamps cal.binsBuiltAt on every signal it writes', async () => {
  const u = {
    ...baseU,
    structures: [],
    feeSchedules: [{ feesEnabled: true, feeSchedule: { rate: 0.05, exponent: 1, takerOnly: true } }],
    cal: { binsVersion: 'bv1', binsBuiltAt: ago(5), liveBins: { [LIVE_BIN.key]: LIVE_BIN }, candidates: [cand] },
  };
  const { deps, calls } = scanDeps(u, new Map());
  deps.ingest.getBooks = async () => books;
  const r = await runScan(deps, { budgetMs: 50_000, now: NOW, clock: () => NOW });
  assert.equal(r.calibration, 'complete');
  assert.equal(r.calOpened, 1);
  for (const s of calls.calWrite[0].next.values()) assert.equal(s.binsBuiltAt, ago(5));
});

test('fmtBinsAsOf: "Dec 17, 14:47 UTC"; absent -> null', () => {
  assert.equal(fmtBinsAsOf('2026-12-17T14:47:09.123Z'), 'Dec 17, 14:47 UTC');
  assert.equal(fmtBinsAsOf('2026-01-02T03:04:00+00:00'), 'Jan 2, 03:04 UTC');
  assert.equal(fmtBinsAsOf(null), null);
  assert.equal(fmtBinsAsOf('nope'), null);
});

// ── calibration_counts() RPC with the loud fallback ──
function countsClient({ rpcReply, samples = 7, markets = 3 }) {
  const calls = { rpc: 0, counts: [] };
  const from = (t) => {
    const b = {
      select: () => b,
      gt: () => b,
      then: (res) => {
        calls.counts.push(t);
        return Promise.resolve({ count: t === 'calibration_samples' ? samples : markets, error: null }).then(res);
      },
    };
    return b;
  };
  return {
    calls,
    client: {
      from,
      rpc: async (name) => {
        calls.rpc++;
        assert.equal(name, 'calibration_counts');
        return rpcReply;
      },
    },
  };
}

test('readCalibrationCounts: RPC row -> numbers, no exact-count reads', async () => {
  const { client, calls } = countsClient({ rpcReply: { data: [{ samples: '193005', markets_with_samples: 41000 }], error: null } });
  const logs = [];
  assert.deepEqual(await readCalibrationCounts(client, (m) => logs.push(m)), { samples: 193005, marketsWithSamples: 41000, source: 'rpc' });
  assert.equal(calls.rpc, 1);
  assert.deepEqual(calls.counts, []);
  assert.deepEqual(logs, []);
});

test('readCalibrationCounts: RPC missing (PGRST202 / 42883) -> exact counts, logged LOUDLY', async () => {
  assert.deepEqual([...RPC_MISSING_CODES], ['PGRST202', '42883']);
  for (const code of RPC_MISSING_CODES) {
    const { client, calls } = countsClient({ rpcReply: { data: null, error: { code, message: 'Could not find the function public.calibration_counts' } } });
    const logs = [];
    assert.deepEqual(await readCalibrationCounts(client, (m) => logs.push(m)), { samples: 7, marketsWithSamples: 3, source: 'exact_count_fallback' });
    assert.deepEqual(calls.counts.sort(), ['calibration_markets', 'calibration_samples']);
    assert.equal(logs.length, 1);
    assert.match(logs[0], new RegExp(`RPC MISSING \\(${code}`));
    assert.match(logs[0], /FALLING BACK/);
  }
});

test('readCalibrationCounts: any other RPC error throws (no silent fallback); a malformed reply throws', async () => {
  let { client, calls } = countsClient({ rpcReply: { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } } });
  await assert.rejects(
    readCalibrationCounts(client, () => {}),
    /calibration_counts: canceling statement/,
  );
  assert.deepEqual(calls.counts, []);
  ({ client } = countsClient({ rpcReply: { data: [], error: null } }));
  await assert.rejects(
    readCalibrationCounts(client, () => {}),
    /unexpected reply/,
  );
});
