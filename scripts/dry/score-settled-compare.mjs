// scripts/dry/score-settled-compare.mjs — READ-ONLY proof for perf 2.8 (settled-first scoring): runs the real runScore
// twice against live data, once with the whole-log read (readUnscoredSignalLogs, PR 1.3) and once settled-first
// (readUnscoredLegs + readSignalLogsFor), with insertScores / insertDisplays replaced by in-memory captures (nothing is
// written: the Supabase client is read-only by construction, scripts/operator-env.mjs mode 'read'). Gamma is shared and
// memoized, so both runs see the same market states. Prints the would-be signal_scores rows / display rows of each,
// whether they are identical (as sets), the tallies and the Supabase response bytes (Accept-Encoding identity) of each
// path's reads.
//
//   node scripts/dry/score-settled-compare.mjs [--prod]
//
// Exit 0 identical · 1 different (or a run aborted).
import { operatorClients } from '../operator-env.mjs';
import { readLiveScores, readUnscoredSignalLogs, readUnscoredLegs, readSignalLogsFor, toRow } from '../../lib/record-store.mjs';
import { runScore } from '../../lib/score-run.mjs';
import { createPoller } from '../../lib/ingest/poller.mjs';

const meter = { bytes: 0, reqs: 0 };
async function metered(input, init = {}) {
  const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set('accept-encoding', 'identity');
  const res = await fetch(input, { ...init, headers });
  const buf = Buffer.from(await res.arrayBuffer());
  meter.bytes += buf.length;
  meter.reqs++;
  return new Response(buf, { status: res.status, statusText: res.statusText, headers: res.headers });
}
const { sr: client, banner } = operatorClients(process.argv.slice(2), { mode: 'read', fetch: metered, label: 'score-settled-compare' });
console.log(banner);

// gamma, memoized: closed=true answers closed markets only, so an asked id that is absent is remembered as open
const poller = createPoller();
const seen = new Map();
let gammaIds = 0;
async function getClosedMarkets(ids) {
  const need = ids.filter((id) => !seen.has(id));
  if (need.length) {
    gammaIds += need.length;
    const got = await poller.getClosedMarkets(need);
    for (const id of need) seen.set(id, got.get(id) ?? null);
  }
  return new Map(ids.filter((id) => seen.get(id)).map((id) => [id, seen.get(id)]));
}

const metered1 =
  (fn) =>
  async (...a) => {
    const b = meter.bytes,
      r = meter.reqs;
    try {
      return await fn(...a);
    } finally {
      metered1.log.push([fn.name, meter.bytes - b, meter.reqs - r]);
    }
  };
metered1.log = [];

async function run(label, store) {
  metered1.log = [];
  const rows = [],
    displays = [],
    logs = [];
  let id = 0;
  const keyOfId = new Map();
  const deps = {
    store: {
      ...store,
      insertScores: async (items) =>
        items.map((it) => {
          const r = toRow(it);
          rows.push(r);
          keyOfId.set(++id, `${r.kind}|${r.signal_id}|${r.basis}|${r.event_seq}|${r.supersedes}`);
          return { id, kind: r.kind, signal_id: r.signal_id, basis: r.basis, event_seq: r.event_seq, supersedes: r.supersedes };
        }),
      insertDisplays: async (ds) => {
        displays.push(...ds);
        return ds.length;
      },
    },
    ingest: { getClosedMarkets },
    log: (...a) => logs.push(a.join(' ')),
  };
  const t0 = Date.now();
  const summary = await runScore(deps, { now: Date.now(), budgetMs: 900_000 });
  const reads = metered1.log.map(([fn, bytes, reqs]) => ({ fn, bytes, reqs }));
  console.log(`\n[${label}] ${Date.now() - t0} ms · ${JSON.stringify({ ...summary, ms: undefined })}`);
  for (const r of reads) console.log(`  ${r.fn.padEnd(24)} ${(r.bytes / 1024).toFixed(1).padStart(9)} KiB  ${r.reqs} req`);
  return {
    summary,
    reads,
    logs: logs.filter((l) => !l.startsWith('[score] {') && !l.startsWith('[score] aborted')).sort(),
    rows: rows.map((r) => JSON.stringify(r)).sort(),
    displays: displays.map((d) => `${keyOfId.get(d.score_id)} ${JSON.stringify(d.display)}`).sort(),
  };
}

const live = metered1(function readLive() {
  return readLiveScores(client);
});
const oldRun = await run('old: whole-log read', {
  readLiveScores: live,
  readUnscoredSignalLogs: metered1(function readUnscoredSignalLogsOld(l) {
    return readUnscoredSignalLogs(l, client);
  }),
});
const newRun = await run('new: settled-first', {
  readLiveScores: live,
  readUnscoredLegs: metered1(function readUnscoredLegsNew(l) {
    return readUnscoredLegs(l, client);
  }),
  readSignalLogsFor: metered1(function readSignalLogsForNew(l, only) {
    return readSignalLogsFor(l, only, client);
  }),
});

const TALLY = ['status', 'candidates', 'scored', 'voided', 'open', 'awaiting', 'remaining', 'errors', 'exclusionsResolved', 'exclusionsCarried'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const checks = [
  ['would-be signal_scores rows', same(oldRun.rows, newRun.rows), `${oldRun.rows.length} vs ${newRun.rows.length}`],
  ['would-be display rows', same(oldRun.displays, newRun.displays), `${oldRun.displays.length} vs ${newRun.displays.length}`],
  [
    'tallies',
    same(
      TALLY.map((k) => oldRun.summary[k]),
      TALLY.map((k) => newRun.summary[k]),
    ),
    TALLY.map((k) => `${k} ${oldRun.summary[k]}/${newRun.summary[k]}`).join(', '),
  ],
  ['error / skip log lines', same(oldRun.logs, newRun.logs), `${oldRun.logs.length} vs ${newRun.logs.length}`],
];
const evBytes = (r) => r.reads.filter((x) => x.fn !== 'readLive').reduce((n, x) => n + x.bytes, 0);
console.log(`\ngamma: ${gammaIds} distinct market ids asked (shared by both runs)`);
console.log(`event-log read bytes (plain): old ${(evBytes(oldRun) / 1048576).toFixed(2)} MiB -> new ${(evBytes(newRun) / 1048576).toFixed(2)} MiB`);
for (const [name, ok, detail] of checks) console.log(`${ok ? 'SAME' : 'DIFF'}  ${name} (${detail})`);
const bad = checks.some(([, ok]) => !ok) || oldRun.summary.status !== 'complete' || newRun.summary.status !== 'complete';
if (bad) {
  const a = new Set(oldRun.rows),
    b = new Set(newRun.rows);
  for (const r of oldRun.rows.filter((x) => !b.has(x)).slice(0, 5)) console.log('  only old:', r.slice(0, 200));
  for (const r of newRun.rows.filter((x) => !a.has(x)).slice(0, 5)) console.log('  only new:', r.slice(0, 200));
}
console.log(bad ? 'DIFFERENT' : 'IDENTICAL');
process.exit(bad ? 1 : 0);
