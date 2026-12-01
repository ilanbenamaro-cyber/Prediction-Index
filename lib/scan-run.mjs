// lib/scan-run.mjs — one edge scan, pure of I/O (deps injected).
// A scan that fails or overruns its budget writes NOTHING: a partial edges_current would make the
// next diff emit false `closed` events. Invalid edges are logged loudly and dropped.
//
// deps = { ingest: { getBooks }, store: { readUniverse, readCurrent, writeScan }, log,
//          detectEdges?, validateEdge?, diffEdges? }   (the last three default to the real ones)
import { detectEdges as realDetect } from '../core/edges/detect.js';
import { validateEdge as realValidate } from '../core/edges/validate.js';
import { feeFnFromSchedule } from './ingest/fees.mjs';
import { diffEdges as realDiff } from './edges-diff.mjs';

/**
 * @param {any} deps
 * @param {{budgetMs:number, now:number|Date, maxUniverseAgeMs?:number, clock?:() => number}} opts
 * @returns {Promise<any>}
 */
export async function runScan(deps, { budgetMs, now, maxUniverseAgeMs = 45 * 60_000, clock = Date.now }) {
  const detect = deps.detectEdges ?? realDetect;
  const validate = deps.validateEdge ?? realValidate;
  const diffFn = deps.diffEdges ?? realDiff;
  const t0 = clock();
  const elapsed = () => clock() - t0;
  const base = { structures: 0, tokens: 0, missingBooks: 0, edges: 0, tradable: 0, opened: 0, resized: 0, closed: 0 };
  const abort = (reason, extra = {}) => {
    const out = { status: 'aborted', ...base, ...extra, ms: elapsed(), reason };
    deps.log('[scan] aborted', JSON.stringify(out));
    return out;
  };
  const nowMs = now instanceof Date ? now.getTime() : Number(now);

  let universe;
  try {
    universe = await deps.store.readUniverse();
  } catch (e) {
    return abort(`readUniverse failed: ${e?.message ?? e}`);
  }
  if (elapsed() > budgetMs) return abort('budget_exceeded');
  const age = universe ? nowMs - Date.parse(universe.refreshedAt) : NaN;
  if (!universe || !Number.isFinite(age) || age < 0 || age > maxUniverseAgeMs) return abort('universe_stale');

  const { structures, feeSchedules } = universe;
  const tokenSet = new Set();
  const tokenFeeFn = new Map(); // token -> fee fn | null (leg.fee indexes feeSchedules; both tokens share the leg's market)
  for (const s of structures) {
    for (const l of s.legs) {
      tokenSet.add(l.yesToken); tokenSet.add(l.noToken);
      const fn = l.fee == null ? null : feeFnFromSchedule((feeSchedules ?? [])[l.fee]);
      tokenFeeFn.set(l.yesToken, fn); tokenFeeFn.set(l.noToken, fn);
    }
  }
  const tokens = [...tokenSet];
  base.structures = structures.length;
  base.tokens = tokens.length;
  base.universeCacheHit = universe.cacheHit === true;

  let books;
  try {
    books = await deps.ingest.getBooks(tokens);
  } catch (e) {
    return abort(`getBooks failed: ${e?.message ?? e}`);
  }
  base.missingBooks = tokens.filter((t) => !books.has(t)).length; // gaps in an otherwise successful /books
  if (elapsed() > budgetMs) return abort('budget_exceeded');

  const feeFnOf = (token) => tokenFeeFn.get(token) ?? null;
  const next = new Map();
  try {
    for (const s of structures) {
      for (const edge of detect(s, books, { feeFnOf, now: nowMs })) {
        const v = validate(edge);
        if (!v.ok) {
          deps.log('[scan] INVALID EDGE dropped', JSON.stringify({ id: edge?.id, eventId: edge?.eventId, errors: v.errors }));
          continue;
        }
        next.set(edge.id, edge);
      }
    }
  } catch (e) {
    return abort(`detect failed: ${e?.message ?? e}`);
  }
  if (elapsed() > budgetMs) return abort('budget_exceeded');

  let diff;
  try {
    const prev = await deps.store.readCurrent();
    diff = diffFn(prev, next);
    if (elapsed() > budgetMs) return abort('budget_exceeded');
    await deps.store.writeScan({ next, diff });
  } catch (e) {
    return abort(`store failed: ${e?.message ?? e}`);
  }

  const out = {
    status: 'complete', ...base,
    edges: next.size,
    tradable: [...next.values()].filter((e) => e.tradable).length,
    opened: diff.opened.length, resized: diff.resized.length, closed: diff.closed.length,
    ms: elapsed(),
  };
  deps.log('[scan]', JSON.stringify(out));
  return out;
}
