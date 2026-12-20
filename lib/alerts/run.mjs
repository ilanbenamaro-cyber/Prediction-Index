// lib/alerts/run.mjs — Alerts v1 (plan 6.2): evaluate the enabled rules at the end of a cron run and write the outbox.
//
//   runScanAlerts      end of /api/scan:     edge, signal, order_break (from the scan's own `next` maps)
//   runScoreAlerts     end of /api/score:    scored (from the score rows this run inserted)
//   runSnapshotAlerts  end of /api/snapshot: move (from the captures this run wrote)
//
// NEVER THROWS and never changes the cron's own result: every outcome is a summary object the route adds under
// `alerts` (status 'disabled' | 'off_no_table' | 'ok' | 'failed' | 'skipped_budget'). Missing 0033 tables are logged
// loudly once per run ("ALERTS OFF") — the deploy-order safety; any other failure is logged as "ALERTS FAILED".
// deps = { store: lib/alerts/store.mjs (or fakes), log, enabled?: boolean (flags.alerts), channels?, siteUrl?,
//          fetchImpl?, now? }.

import { KINDS_OF_SOURCE, usableRule, scanCandidates, scanRows, scoreRows, moveRows, isoOf } from './rules.mjs';
import { deliverAlerts } from './deliver.mjs';

const isTablesMissing = (e) => e?.name === 'AlertsTablesMissing';

async function guarded(deps, source, body) {
  if (deps.enabled === false) return { status: 'disabled' };
  try {
    return await body();
  } catch (e) {
    if (isTablesMissing(e)) {
      deps.log(`[alerts] ALERTS OFF (${source}): ${e.message}`);
      return { status: 'off_no_table' };
    }
    deps.log(`[alerts] ALERTS FAILED (${source})`, e?.message ?? String(e));
    return { status: 'failed' }; // the error text is in the log only (never in a response body, D38)
  }
}

async function readRules(deps, source) {
  const { rows, capped } = await deps.store.readEnabledRules([...KINDS_OF_SOURCE[source]]);
  if (capped) deps.log(`[alerts] RULES CAPPED (${source}): read ${rows.length} enabled rules; later ones were not evaluated`);
  const rules = rows.map(usableRule).filter(Boolean);
  const bad = rows.length - rules.length;
  if (bad) deps.log(`[alerts] ${bad} enabled rule(s) with unusable params skipped (${source})`);
  return rules;
}

async function writeAndDeliver(deps, rules, rows) {
  const inserted = rows.length ? await deps.store.insertOutbox(rows) : [];
  let delivery = { status: 'dormant' };
  if (inserted.length && (deps.channels?.email || deps.channels?.telegram)) {
    delivery = await deliverAlerts({ store: deps.store, log: deps.log, fetchImpl: deps.fetchImpl, now: deps.now }, inserted, {
      channels: deps.channels,
      rulesById: new Map(rules.map((r) => [r.id, r])),
      siteUrl: deps.siteUrl ?? '',
    });
  }
  return { inserted: inserted.length, duplicates: rows.length - inserted.length, delivery };
}

/**
 * @param {any} deps
 * @param {{ edges?: Map<string, any>, edgePrev?: Map<string, any>, signals?: Map<string, any>, signalPrev?: Map<string, any>, nowMs: number }} r
 */
export function runScanAlerts(deps, { edges = new Map(), edgePrev = new Map(), signals = new Map(), signalPrev = new Map(), nowMs }) {
  return guarded(deps, 'scan', async () => {
    const rules = await readRules(deps, 'scan');
    if (!rules.length) return { status: 'ok', rules: 0, matched: 0, inserted: 0 };
    const watchByUser = rules.some((r) => r.kind === 'order_break')
      ? await deps.store.readWatchByUser([...new Set(rules.filter((r) => r.kind === 'order_break').map((r) => r.userId))])
      : new Map();
    const candidates = scanCandidates({ rules, edges, signals, watchByUser, nowMs });
    // the episode = the current row's first_seen_at: from the scan's prev map, else (opened this scan) read back
    const prevOf = { edge: edgePrev, calibration: signalPrev };
    const known = { edge: new Map(), calibration: new Map() };
    const need = { edge: new Set(), calibration: new Set() };
    for (const c of candidates) {
      const seen = isoOf(prevOf[c.kind]?.get(c.item.id)?.firstSeenAt);
      if (seen) known[c.kind].set(c.item.id, seen);
      else need[c.kind].add(c.item.id);
    }
    for (const kind of /** @type {const} */ (['edge', 'calibration'])) {
      if (!need[kind].size) continue;
      for (const [id, t] of await deps.store.readFirstSeen(kind, [...need[kind]])) known[kind].set(id, t);
    }
    const { rows, skipped } = scanRows(candidates, (kind, id) => known[kind].get(id) ?? null);
    if (skipped) deps.log(`[alerts] ${skipped} match(es) without a current row skipped (scan)`);
    return { status: 'ok', rules: rules.length, matched: rows.length, ...(await writeAndDeliver(deps, rules, rows)) };
  });
}

/**
 * @param {any} deps
 * @param {{ scores: any[], nowMs: number }} r scores = rows the score run inserted (with kind, signalId, basis, status, …)
 */
export function runScoreAlerts(deps, { scores, nowMs }) {
  return guarded(deps, 'score', async () => {
    if (!scores?.length) return { status: 'ok', rules: null, matched: 0, inserted: 0 };
    const rules = await readRules(deps, 'score');
    if (!rules.length) return { status: 'ok', rules: 0, matched: 0, inserted: 0 };
    const rows = scoreRows({ rules, scores, nowIso: new Date(nowMs).toISOString() });
    return { status: 'ok', rules: rules.length, matched: rows.length, ...(await writeAndDeliver(deps, rules, rows)) };
  });
}

/**
 * @param {any} deps
 * @param {{ runStartedAt: string, nowMs: number }} r
 */
export function runSnapshotAlerts(deps, { runStartedAt, nowMs }) {
  return guarded(deps, 'snapshot', async () => {
    const rules = await readRules(deps, 'snapshot');
    if (!rules.length) return { status: 'ok', rules: 0, matched: 0, inserted: 0 };
    const watchByUser = await deps.store.readWatchByUser([...new Set(rules.map((r) => r.userId))]);
    const ids = new Set();
    for (const s of watchByUser.values()) for (const id of s) ids.add(id);
    if (!ids.size) return { status: 'ok', rules: rules.length, matched: 0, inserted: 0 };
    const sinceDate = new Date(nowMs - 3 * 86_400_000).toISOString().slice(0, 10);
    const pairs = await deps.store.readMovePairs([...ids], { sinceDate });
    const rows = moveRows({ rules, pairs, watchByUser, runStartedAt });
    return { status: 'ok', rules: rules.length, matched: rows.length, ...(await writeAndDeliver(deps, rules, rows)) };
  });
}
