// test/plausibility.test.js — the plausibility monitor's rule functions (lib/plausibility.mjs),
// hermetic: plain-object fixtures, an injected clock, no DB or network. Each rule gets a
// fires case and a quiet case, at its threshold boundary where it has one. Thresholds come from
// notes/2026-12-plausibility-monitor-rules-review.md (approved 2026-12-01).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePlausibility, T } from '../lib/plausibility.mjs';

const H = 3600e3;
const NOW = Date.parse('2026-12-01T06:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

/** Ledger rows for every 02/18 slot from `fromMs` up to now (status completed). */
function ledger(fromMs, toMs = NOW, extra = {}) {
  const out = []; let id = 1;
  for (let t = Math.ceil(fromMs / H) * H; t <= toMs; t += H) {
    const d = new Date(t); const hr = d.getUTCHours(); if (hr !== 2 && hr !== 18) continue;
    out.push({ id: id++, started_at: iso(t + 2000), completed_at: iso(t + 5000), run_date: d.toISOString().slice(0, 10), snapshot_hour: hr, status: 'completed', failed: 0, failures: [], backfill_retried: [], ...extra });
  }
  return out;
}
/** Cron history rows for one market at every 02/18 slot in [fromMs, toMs], value from fn(i). */
function series(id, fromMs, toMs, fn = () => 0.4, extra = {}) {
  const out = []; let i = 0;
  for (let t = Math.ceil(fromMs / H) * H; t <= toMs; t += H) {
    const d = new Date(t); const hr = d.getUTCHours(); if (hr !== 2 && hr !== 18) continue;
    out.push({ market_id: id, snapshot_date: d.toISOString().slice(0, 10), snapshot_hour: hr, source: 'cron', probability: fn(i++), dominant_prob: null, dominant_outcome: null, implied_median: null, ...extra });
  }
  return out;
}
const leg = (o = {}) => ({ midpoint: '0.4', best_bid: '0.39', best_ask: '0.41', midpoint_source: 'clob_midpoint', ...o });
function latestRow(id, { lc = 'OPEN', mv = '1.14.0', legs = [leg()], derived = { kind: 'binary', probability: 0.4, probability_no: 0.6 }, fetched = NOW - H } = {}) {
  return { market_id: id, lifecycle_state: lc, methodology_version: mv, fetched_at: iso(fetched), record: { snapshot: { raw_inputs: legs, derived } } };
}
/** A healthy prod world: one watched OPEN binary, full ledger + history for 10 days. */
function world(over = {}) {
  const from = NOW - 10 * 24 * H;
  return {
    env: 'prod', now: NOW,
    markets: [{ id: 'm1', kind: 'binary', resolution_status: 'open', backfill_status: 'done', config: { resolves: '2027-06-30' } }],
    latest: [latestRow('m1')],
    history: series('m1', from, NOW - 4 * H, (i) => 0.4 + (i % 2) * 0.01),
    cronRuns: ledger(from),
    watchedSince: { m1: from - 24 * H },
    calibration: { binsBuiltAt: iso(NOW - 3 * H), newestProcessedAt: iso(NOW - 3 * H) },
    ...over,
  };
}
const rules = (fs) => fs.map((f) => `${f.rule}:${f.severity}`);
const only = (fs, rule) => fs.filter((f) => f.rule === rule);

test('healthy world → no RED or AMBER findings', () => {
  const fs = evaluatePlausibility(world()).filter((f) => f.severity !== 'INFO');
  assert.deepEqual(rules(fs), []);
});

// ---- R1 heartbeat / META ----
test('R1: empty genuine ledger on prod is RED (the watcher is broken)', () => {
  const fs = only(evaluatePlausibility(world({ cronRuns: [{ id: 1, run_date: '1999-01-01', snapshot_hour: 2, started_at: '1999-01-01T02:00:00Z', status: 'completed', failed: 0, failures: [], backfill_retried: [] }] })), 'R1');
  assert.equal(fs.length, 1); assert.equal(fs[0].severity, 'RED');
});
test('R1: newest ledger row older than 14h is RED; 13h is quiet', () => {
  const stale = ledger(NOW - 5 * 24 * H, NOW - 15 * H);
  const lastAge = (NOW - Date.parse(stale.at(-1).started_at)) / H;
  assert.ok(lastAge > T.HEARTBEAT_H);
  assert.equal(only(evaluatePlausibility(world({ cronRuns: stale })), 'R1')[0]?.severity, 'RED');
  // a row exactly at 13h old → quiet
  const fresh = [{ ...stale.at(-1), id: 99, started_at: iso(NOW - 13 * H) }];
  assert.equal(only(evaluatePlausibility(world({ cronRuns: [...stale, ...fresh] })), 'R1').length, 0);
});
test('R1/R2/R3/R4/R6 do not run on dev (no cron there)', () => {
  const fs = evaluatePlausibility(world({ env: 'dev', cronRuns: [], history: [] }));
  for (const r of ['R1', 'R2', 'R3', 'R4', 'R5', 'R6']) assert.equal(only(fs, r).length, 0, r);
});

// ---- R2 missed slot (72h window) ----
test('R2: a missing slot inside 72h is RED; one older than 72h is ignored', () => {
  const runs = ledger(NOW - 10 * 24 * H);
  const recent = runs.at(-2); // a slot within 72h
  const old = runs.find((r) => NOW - Date.parse(r.started_at) > 4 * 24 * H);
  const fs = only(evaluatePlausibility(world({ cronRuns: runs.filter((r) => r !== recent && r !== old) })), 'R2');
  assert.equal(fs.length, 1); assert.equal(fs[0].severity, 'RED');
  assert.equal(fs[0].slot, `${recent.run_date}/${recent.snapshot_hour}`);
});
test('R2: the current slot is not owed until its grace period passes', () => {
  const now = Date.parse('2026-12-01T02:10:00Z'); // 02:00 slot started 10 min ago, no row yet
  const w = world({ now, cronRuns: ledger(now - 10 * 24 * H, now - 3 * H) });
  assert.equal(only(evaluatePlausibility(w), 'R2').length, 0);
});

// ---- R3 orphaned run ----
test('R3: started row >10 min old with the slot history present is AMBER; missing history → RED', () => {
  const runs = ledger(NOW - 10 * 24 * H);
  const last = runs.at(-1); last.status = 'started'; last.completed_at = null;
  const w = world({ cronRuns: runs, history: series('m1', NOW - 10 * 24 * H, NOW) });
  assert.equal(only(evaluatePlausibility(w), 'R3')[0]?.severity, 'AMBER');
  const slotKey = (h) => `${h.snapshot_date}/${h.snapshot_hour}`;
  const w2 = world({ cronRuns: runs, history: w.history.filter((h) => slotKey(h) !== `${last.run_date}/${last.snapshot_hour}`) });
  assert.equal(only(evaluatePlausibility(w2), 'R3')[0]?.severity, 'RED');
});
test('R3: a started row under 10 min old is quiet (still running)', () => {
  const now = Date.parse('2026-12-01T02:05:00Z');
  const runs = ledger(now - 10 * 24 * H, now);
  runs.at(-1).status = 'started';
  assert.equal(only(evaluatePlausibility(world({ now, cronRuns: runs })), 'R3').length, 0);
});

// ---- R4 truncated / failures ----
test('R4: a failed run in 72h is AMBER; the same market failing 3 consecutive runs is RED', () => {
  const runs = ledger(NOW - 10 * 24 * H);
  const fail = { failed: 1, failures: [{ id: 'm1', error: 'Gateway Timeout' }] };
  Object.assign(runs.at(-1), fail);
  let fs = only(evaluatePlausibility(world({ cronRuns: runs })), 'R4');
  assert.deepEqual(fs.map((f) => f.severity), ['AMBER']);
  Object.assign(runs.at(-2), fail); Object.assign(runs.at(-3), fail);
  fs = only(evaluatePlausibility(world({ cronRuns: runs })), 'R4');
  assert.ok(fs.some((f) => f.severity === 'RED' && f.id === 'm1'));
});
test('R4: status truncated is AMBER', () => {
  const runs = ledger(NOW - 10 * 24 * H); runs.at(-1).status = 'truncated';
  assert.equal(only(evaluatePlausibility(world({ cronRuns: runs })), 'R4')[0]?.severity, 'AMBER');
});

// ---- R5 backfill stuck ----
test('R5: failed backfill retried in the last 4 runs is AMBER; 3 runs is quiet', () => {
  const runs = ledger(NOW - 10 * 24 * H);
  const markets = [{ ...world().markets[0], backfill_status: 'failed' }];
  for (const r of runs.slice(-3)) r.backfill_retried = ['m1'];
  assert.equal(only(evaluatePlausibility(world({ markets, cronRuns: runs })), 'R5').length, 0);
  runs.at(-4).backfill_retried = ['m1'];
  assert.equal(only(evaluatePlausibility(world({ markets, cronRuns: runs })), 'R5')[0]?.severity, 'AMBER');
});

// ---- R6 S5 cron-clock ----
test('R6: newest cron row >20h old on a watched OPEN market is RED', () => {
  const h = series('m1', NOW - 10 * 24 * H, NOW - 21 * H);
  assert.equal(only(evaluatePlausibility(world({ history: h })), 'R6').find((f) => f.severity === 'RED')?.id, 'm1');
});
test('R6: watched-since gate — a market added 2h ago with no rows is quiet', () => {
  const fs = only(evaluatePlausibility(world({ history: [], watchedSince: { m1: NOW - 2 * H } })), 'R6');
  assert.equal(fs.length, 0);
});
test('R6: resolved markets are exempt', () => {
  const w = world({ history: [], latest: [latestRow('m1', { lc: 'RESOLVED' })], markets: [{ ...world().markets[0], resolution_status: 'resolved' }] });
  assert.equal(only(evaluatePlausibility(w), 'R6').length, 0);
});
test('R6 coverage: >2 missing slots in 7 days (after watched-since) is AMBER', () => {
  const full = series('m1', NOW - 10 * 24 * H, NOW - 4 * H);
  const holed = full.filter((_, i) => ![full.length - 3, full.length - 4, full.length - 5].includes(i));
  assert.ok(only(evaluatePlausibility(world({ history: holed })), 'R6').some((f) => f.severity === 'AMBER'));
  const two = full.filter((_, i) => ![full.length - 3, full.length - 4].includes(i));
  assert.equal(only(evaluatePlausibility(world({ history: two })), 'R6').length, 0);
});

// ---- R7 S8 stuck transition ----
test('R7: resolution_status ≠ latest lifecycle — RED watched, AMBER browse', () => {
  const markets = [{ ...world().markets[0], resolution_status: 'resolved' }, { id: 'b1', kind: 'binary', resolution_status: 'resolved', config: {} }];
  const latest = [latestRow('m1'), latestRow('b1')];
  const fs = only(evaluatePlausibility(world({ markets, latest })), 'R7');
  assert.deepEqual(fs.map((f) => `${f.id}:${f.severity}`).sort(), ['b1:AMBER', 'm1:RED']);
});

// ---- R8 OPEN past end ----
test('R8: watched OPEN >3 days past config.resolves is AMBER; 2 days is quiet', () => {
  const at = (d) => [{ ...world().markets[0], config: { resolves: iso(NOW - d * 24 * H) } }];
  assert.equal(only(evaluatePlausibility(world({ markets: at(4) })), 'R8')[0]?.severity, 'AMBER');
  assert.equal(only(evaluatePlausibility(world({ markets: at(2) })), 'R8').length, 0);
});

// ---- R9 / R10 witness ----
test('R9: exact-0.5 midpoint without a two-sided book is RED (and not double-reported as R10)', () => {
  const fs = evaluatePlausibility(world({ latest: [latestRow('m1', { legs: [leg({ midpoint: '0.5', best_bid: '0', best_ask: '1' })] })] }));
  assert.equal(only(fs, 'R9')[0]?.severity, 'RED');
  assert.equal(only(fs, 'R10').length, 0);
});
test('R9: a real 0.5 midpoint over a live two-sided book is quiet', () => {
  const fs = evaluatePlausibility(world({ latest: [latestRow('m1', { legs: [leg({ midpoint: '0.5', best_bid: '0.49', best_ask: '0.51' })] })] }));
  assert.equal(only(fs, 'R9').length, 0);
});
test('R9: exact-0.5 last_trade stored before 1.12.0 is RED; on 1.12.0+ it is quiet', () => {
  const lt = [leg({ midpoint: '0.5', best_bid: null, best_ask: null, midpoint_source: 'last_trade' })];
  assert.equal(only(evaluatePlausibility(world({ latest: [latestRow('m1', { legs: lt, mv: '1.10.0' })] })), 'R9')[0]?.severity, 'RED');
  assert.equal(only(evaluatePlausibility(world({ latest: [latestRow('m1', { legs: lt, mv: '1.12.0' })] })), 'R9').length, 0);
});
test('R10: a midpoint leg with a one-sided book is RED', () => {
  const fs = evaluatePlausibility(world({ latest: [latestRow('m1', { legs: [leg({ midpoint: '0.0005', best_bid: '0', best_ask: '0.001' })] })] }));
  assert.equal(only(fs, 'R10')[0]?.severity, 'RED');
});
test('R9/R10 on browse records are INFO counts, never RED', () => {
  const markets = [...world().markets, { id: 'b1', kind: 'binary', resolution_status: 'open', config: {} }];
  const latest = [latestRow('m1'), latestRow('b1', { legs: [leg({ midpoint: '0.5', best_bid: '0', best_ask: '1' })] })];
  const fs = evaluatePlausibility(world({ markets, latest }));
  assert.equal(fs.filter((f) => f.severity === 'RED').length, 0);
  assert.ok(fs.some((f) => f.severity === 'INFO' && f.rule === 'R9'));
});

// ---- R11 range ----
test('R11: out-of-range or non-finite served probability is RED; an omitted key is fine', () => {
  const bad = latestRow('m1', { derived: { kind: 'categorical', outcomes: [{ probability: 1.2 }, { raw_probability: 0.3 }] } });
  const fs = only(evaluatePlausibility(world({ latest: [bad] })), 'R11');
  assert.equal(fs.length, 1); assert.equal(fs[0].severity, 'RED');
});
test('R11: binary p + p_no ≠ 1 is RED', () => {
  const bad = latestRow('m1', { derived: { kind: 'binary', probability: 0.4, probability_no: 0.5 } });
  assert.equal(only(evaluatePlausibility(world({ latest: [bad] })), 'R11')[0]?.severity, 'RED');
});

// ---- R12 de-vig sum ----
test('R12: de-vigged board with raw sum outside [0.8, 1.2] is RED; raw-display board is quiet', () => {
  const markets = [{ ...world().markets[0], kind: 'categorical' }];
  const devig = (raws) => ({ kind: 'categorical', outcomes: raws.map((r) => ({ raw_probability: r, probability: r / raws.reduce((a, b) => a + b, 0) })) });
  assert.equal(only(evaluatePlausibility(world({ markets, latest: [latestRow('m1', { derived: devig([0.5, 0.9]) })] })), 'R12')[0]?.severity, 'RED');
  assert.equal(only(evaluatePlausibility(world({ markets, latest: [latestRow('m1', { derived: devig([0.5, 0.52]) })] })), 'R12').length, 0);
  const raw = { kind: 'categorical', outcomes: [{ raw_probability: 0.5, probability: 0.5 }, { raw_probability: 0.9, probability: 0.9 }] };
  assert.equal(only(evaluatePlausibility(world({ markets, latest: [latestRow('m1', { derived: raw })] })), 'R12').length, 0);
});

// ---- R13 wide book ----
test('R13: midpoint over a spread > 0.25 is AMBER; 0.25 exactly is quiet', () => {
  const at = (bid, ask) => [latestRow('m1', { legs: [leg({ best_bid: String(bid), best_ask: String(ask) })] })];
  assert.equal(only(evaluatePlausibility(world({ latest: at(0.003, 0.278) })), 'R13')[0]?.severity, 'AMBER');
  assert.equal(only(evaluatePlausibility(world({ latest: at(0.25, 0.5) })), 'R13').length, 0);
});

// ---- R14 jump ----
test('R14: a >0.30 cron move within 24h in the last 72h is AMBER; a lead change is not a jump', () => {
  const h = series('m1', NOW - 10 * 24 * H, NOW - 4 * H);
  h.at(-1).probability = 0.8; // prior 0.4/0.41 → |Δ| ≈ 0.4
  assert.equal(only(evaluatePlausibility(world({ history: h })), 'R14')[0]?.severity, 'AMBER');
  const c = series('m1', NOW - 10 * 24 * H, NOW - 4 * H, () => null, { dominant_prob: 0.4, dominant_outcome: 'A' });
  Object.assign(c.at(-1), { dominant_prob: 0.8, dominant_outcome: 'B' });
  assert.equal(only(evaluatePlausibility(world({ history: c })), 'R14').length, 0);
});
test('R14: a jump older than 72h is ignored', () => {
  const h = series('m1', NOW - 10 * 24 * H, NOW - 4 * H);
  h[3].probability = 0.9;
  assert.equal(only(evaluatePlausibility(world({ history: h })), 'R14').length, 0);
});

// ---- R15 frozen ----
test('R15: identical value for >6 trailing cron slots on a watched OPEN market is AMBER; 6 is quiet', () => {
  const h = series('m1', NOW - 10 * 24 * H, NOW - 4 * H, (i) => 0.4 + (i % 2) * 0.01);
  for (const r of h.slice(-7)) r.probability = 0.55;
  assert.equal(only(evaluatePlausibility(world({ history: h })), 'R15')[0]?.severity, 'AMBER');
  h.at(-7).probability = 0.56;
  assert.equal(only(evaluatePlausibility(world({ history: h })), 'R15').length, 0);
});

// ---- R16 calibration refresh heartbeat (PR 1.6) ----
const cal = (binsH, ledgerH) => ({ calibration: { binsBuiltAt: iso(NOW - binsH * H), newestProcessedAt: iso(NOW - ledgerH * H) } });
test('R16: bins 29h old and ledger 29h old → quiet; threshold is the shared 30h', () => {
  assert.equal(T.CAL_AGE_H, 30);
  assert.equal(only(evaluatePlausibility(world(cal(29, 29))), 'R16').length, 0);
});
test('R16: bins built 31h ago → RED (ledger fresh)', () => {
  const fs = only(evaluatePlausibility(world(cal(31, 1))), 'R16');
  assert.deepEqual(rules(fs), ['R16:RED']); assert.match(fs[0].detail, /bins/);
});
test('R16: newest processed_at 31h ago → RED (bins fresh)', () => {
  const fs = only(evaluatePlausibility(world(cal(1, 31))), 'R16');
  assert.deepEqual(rules(fs), ['R16:RED']); assert.match(fs[0].detail, /processed_at/);
});
test('R16: no bins row, or freshness not loaded on prod → RED (fail loud)', () => {
  assert.deepEqual(rules(only(evaluatePlausibility(world({ calibration: null })), 'R16')), ['R16:RED']);
  assert.deepEqual(rules(only(evaluatePlausibility(world({ calibration: undefined })), 'R16')), ['R16:RED']);
});
test('R16 does not run on dev', () => {
  assert.equal(only(evaluatePlausibility(world({ env: 'dev', ...cal(200, 200) })), 'R16').length, 0);
  assert.equal(only(evaluatePlausibility(world({ env: 'dev', calibration: undefined })), 'R16').length, 0);
});

test('R1 heartbeat equals the hosted snapshot stale threshold (17 h): a 16 h gap between 02:00 and 18:00 runs is not RED', () => {
  assert.equal(T.HEARTBEAT_H, 17);
});
