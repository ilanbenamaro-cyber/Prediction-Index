// scripts/ops/record-supersede.mjs — operator exclusion / correction of a signal's score (owner decision O7, spec §7).
//
//   node scripts/ops/record-supersede.mjs --exclude <kind>:<signalId> --reason "<text>" [--prod] [--apply]
//   node scripts/ops/record-supersede.mjs --correct <kind>:<signalId>                    [--prod] [--apply]
//
// DRY by default: prints the target banner and the row that would be appended; writes nothing. Writes happen only
// with --apply (and hit prod only when --prod is also given). Rows are appended and supersede the live row; nothing
// is edited. Flow: dry run -> show owner -> owner OK -> re-run with --apply.
// --exclude is per SIGNAL (lib/record-supersede.mjs planExclusion): when the signal has a qualifying event, the
// qualified key is excluded (pre-resolution row if not scored yet) and a live anchor row is excluded too; every row
// that would be appended is printed.
// Exit: 0 ok · 1 failure · 2 not run (bad args / env / not found / refused).

import { operatorClients } from '../operator-env.mjs';
import { readSignalLogs, chainTails, insertScores, toRow, scoreKey } from '../../lib/record-store.mjs';
import { readAllPages } from '../../lib/screener-format.mjs';
import { createPoller } from '../../lib/ingest/poller.mjs';
import { qualifyingEvent, scoreSignal } from '../../core/record/score.js';
import { parseSupersedeArgs, buildSupersede, planExclusion } from '../../lib/record-supersede.mjs';

const die = (m, code = 2) => { console.error(`[record-supersede] NOT RUN: ${m}`); process.exit(code); };

// dry run = read-only client by construction; writes only with --apply (operator-env mode 'apply')
const { rest, banner, sr: client } = operatorClients(process.argv.slice(2), { mode: 'apply', label: 'record-supersede' });
let args;
try { args = parseSupersedeArgs(rest); } catch (e) { die(e.message); }
console.log(`[record-supersede] ${banner}`);
console.log(`[record-supersede] ${args.apply ? 'APPLY' : 'DRY RUN (nothing written; add --apply after owner OK)'}`);

const legIds = (kind, p) => (kind === 'calibration' ? [String(p.marketId)] : p.legs.map((l) => String(l.marketId)));

try {
  const logs = await readSignalLogs(client);
  const lg = logs.find((l) => l.kind === args.kind && l.signalId === args.signalId);
  if (!lg) die(`no ${args.kind} signal "${args.signalId}" in the event logs`);

  const rows = await readAllPages((from, to) => client.from('signal_scores').select('*')
    .order('id', { ascending: true }).range(from, to));
  const { tails, duplicates } = chainTails(rows);
  if (duplicates.length) die(`two live rows for ${duplicates[0].key}; fix before superseding`, 1);

  if (args.mode === 'exclude') {
    const { items, skipped } = planExclusion({ lg, tails, reason: args.reason });
    for (const sk of skipped) console.log(`[record-supersede] skipped ${sk}`);
    for (const item of items) {
      const lv = tails.get(scoreKey(item.kind, item.signalId, item.basis));
      console.log(`[record-supersede] exclude ${args.kind}:${args.signalId} basis=${item.basis} live=${lv ? `#${lv.id} (${lv.status})` : 'none'}`);
      console.log(JSON.stringify(toRow(item), null, 2));
    }
    if (!args.apply) process.exit(0);
    await insertScores(items, client);
    console.log(`[record-supersede] applied: ${items.length} row(s) inserted and confirmed live`);
    process.exit(0);
  }

  /** @type {'qualified'|'anchor'} */
  let basis = 'qualified';
  let ev = qualifyingEvent(lg.events);
  if (!ev) {
    basis = 'anchor';
    ev = lg.anchorSeq == null ? null : lg.events.find((e) => e.seq === lg.anchorSeq) ?? null;
    if (!ev) die(`${args.kind}:${args.signalId} has no qualifying event and no anchor event`);
  }

  const live = tails.get(scoreKey(args.kind, args.signalId, basis)) ?? null;

  if (!live) die(`${args.kind}:${args.signalId} (${basis}) has no live score to correct`);
  const markets = await createPoller().getClosedMarkets(legIds(args.kind, ev.payload));
  const rescored = scoreSignal(args.kind, ev.payload, markets);
  const item = buildSupersede({
    live, mode: args.mode, reason: args.reason, rescored,
    target: { kind: args.kind, signalId: args.signalId, basis, eventSeq: ev.seq },
  });
  console.log(`[record-supersede] ${args.mode} ${args.kind}:${args.signalId} basis=${basis} live=${live ? `#${live.id} (${live.status})` : 'none'}`);
  console.log(JSON.stringify(toRow(item), null, 2));
  if (!args.apply) process.exit(0);
  await insertScores([item], client);
  console.log('[record-supersede] applied: row inserted and confirmed live');
} catch (e) {
  console.error(`[record-supersede] FAILED: ${e?.message ?? e}`);
  process.exit(e?.message?.startsWith('buildSupersede:') ? 2 : 1);
}
