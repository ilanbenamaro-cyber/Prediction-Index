// lib/universe-run.mjs — universe refresh runner, pure of I/O (deps injected).
// Walks the full gamma universe, classifies each event's structure (text-only), and replaces the
// stored universe ONLY when the whole walk finished inside the budget. Any failure / overrun /
// empty result writes NOTHING (a partial universe would silently drop edges from every scan).
//
// deps = { ingest: { listUniverse }, store: { writeUniverse }, log }
import { classifyEventStructure } from '../core/edges/structure.js';

/**
 * @param {any} deps
 * @param {{budgetMs:number, clock?:() => number}} opts
 * @returns {Promise<any>}
 */
export async function runUniverseRefresh(deps, { budgetMs, clock = Date.now }) {
  const t0 = clock();
  const elapsed = () => clock() - t0;
  const abort = (reason, extra = {}) => {
    const out = { status: 'aborted', events: 0, structures: 0, ms: elapsed(), reason, ...extra };
    deps.log('[universe] aborted', JSON.stringify(out));
    return out;
  };

  let events;
  try {
    events = await deps.ingest.listUniverse();
  } catch (e) {
    return abort(`listUniverse failed: ${e?.message ?? e}`);
  }
  if (elapsed() > budgetMs) return abort('budget_exceeded', { events: events.length });

  const structures = [];
  const wanted = new Set();
  for (const ev of events) {
    const s = classifyEventStructure(ev);
    if (!s) continue;
    structures.push(s);
    for (const l of s.legs) { wanted.add(l.yesToken); wanted.add(l.noToken); }
  }

  // tokenId -> fee fields, from the market objects (clobTokenIds -> that market's fee fields).
  const fees = {};
  for (const ev of events) {
    for (const m of ev.markets ?? []) {
      for (const t of m.clobTokenIds ?? []) {
        if (wanted.has(String(t))) fees[String(t)] = { feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule };
      }
    }
  }

  if (elapsed() > budgetMs) return abort('budget_exceeded', { events: events.length, structures: structures.length });
  // An empty classification is far more likely an upstream anomaly than a real empty market;
  // never overwrite a good stored universe with nothing.
  if (structures.length === 0) return abort('no_structures', { events: events.length });

  try {
    await deps.store.writeUniverse({ structures, fees, events: events.length });
  } catch (e) {
    return abort(`writeUniverse failed: ${e?.message ?? e}`, { events: events.length, structures: structures.length });
  }
  const out = { status: 'complete', events: events.length, structures: structures.length, ms: elapsed() };
  deps.log('[universe]', JSON.stringify(out));
  return out;
}
