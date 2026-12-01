// lib/universe-run.mjs — universe refresh runner, pure of I/O (deps injected).
// Walks the full gamma universe, classifies each event's structure (text-only), and replaces the
// stored universe ONLY when the whole walk finished inside the budget. Any failure / overrun /
// empty result writes NOTHING (a partial universe would silently drop edges from every scan).
//
// deps = { ingest: { listUniverse }, store: { writeUniverse }, log }
import { classifyEventStructure } from '../core/edges/structure.js';
import { encodeUniverse } from './universe-codec.mjs';

// key-sorted JSON so equal schedules dedupe regardless of field order
const canonicalJson = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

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

  // tokenId -> index into feeSchedules (distinct {feesEnabled, feeSchedule} objects; only a handful exist).
  // Both tokens of a leg share one market, so one `fee` index per stored leg; null = no fee info.
  const feeSchedules = [];
  const feeIdx = new Map(); // canonical JSON -> index
  const tokenFee = new Map(); // String(tokenId) -> index
  for (const ev of events) {
    for (const m of ev.markets ?? []) {
      let idx = null;
      if (m.feesEnabled !== undefined || m.feeSchedule !== undefined) {
        const info = { feesEnabled: m.feesEnabled, feeSchedule: m.feeSchedule };
        const key = canonicalJson(info);
        if (!feeIdx.has(key)) { feeIdx.set(key, feeSchedules.length); feeSchedules.push(JSON.parse(key)); }
        idx = feeIdx.get(key);
      }
      for (const t of m.clobTokenIds ?? []) if (wanted.has(String(t))) tokenFee.set(String(t), idx);
    }
  }
  const stored = structures.map((s) => ({
    ...s,
    legs: s.legs.map((l) => ({ ...l, fee: tokenFee.get(String(l.yesToken)) ?? null })),
  }));

  if (elapsed() > budgetMs) return abort('budget_exceeded', { events: events.length, structures: structures.length });
  // An empty classification is far more likely an upstream anomaly than a real empty market;
  // never overwrite a good stored universe with nothing.
  if (structures.length === 0) return abort('no_structures', { events: events.length });

  let enc;
  try {
    enc = encodeUniverse({ structures: stored, feeSchedules, events: events.length });
  } catch (e) {
    return abort(`encodeUniverse failed: ${e?.message ?? e}`, { events: events.length, structures: structures.length });
  }
  if (elapsed() > budgetMs) return abort('budget_exceeded', { events: events.length, structures: structures.length });
  let written;
  try {
    written = await deps.store.writeUniverse(enc, { events: events.length });
  } catch (e) {
    return abort(`writeUniverse failed: ${e?.message ?? e}`, { events: events.length, structures: structures.length });
  }
  if (written?.cleanupError) deps.log('[universe] old-chunk cleanup failed (new universe is live)', written.cleanupError);
  const out = {
    status: 'complete', events: events.length, structures: structures.length,
    bytes: enc.bytes, gzBytes: enc.gzBytes, chunks: enc.chunks.length, ms: elapsed(),
  };
  deps.log('[universe]', JSON.stringify(out));
  return out;
}
