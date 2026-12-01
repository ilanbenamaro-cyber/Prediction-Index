// lib/verify-edges-checks.mjs — pure check functions behind scripts/verify-edges.mjs (no env, no network).
// Each returns { failures: string[], notes: string[], ... }; the script does the (read-only) I/O.

import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/edges/detect.js';
import { walkBasket } from '../core/edges/book.js';
import { validateEdge } from '../core/edges/validate.js';
import { feeFnFromSchedule } from './ingest/fees.mjs';

export const UNIVERSE_MAX_AGE_MS = 45 * 60_000;
export const EDGES_MAX_AGE_MS = 5 * 60_000;
const TOL = 1e-6;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** @param {{pointer:object|null, chunkRows:{idx:number,data:string}[], nowMs:number, decode:(a:{chunks:string[],sha256:string})=>object}} a */
export function checkUniverse({ pointer, chunkRows, nowMs, decode }) {
  const failures = [], notes = [];
  if (!pointer) return { failures: ['universe: no scan_universe pointer row (id=1)'], notes, decoded: null };
  if (!pointer.version) return { failures: ['universe: pointer has null version (no universe written since migration 0018)'], notes, decoded: null };
  const age = nowMs - Date.parse(pointer.refreshed_at);
  if (!Number.isFinite(age)) failures.push(`universe: refreshed_at unparseable (${pointer.refreshed_at})`);
  else if (age < 0) failures.push(`universe: refreshed_at is in the future (${pointer.refreshed_at})`);
  else if (age > UNIVERSE_MAX_AGE_MS) failures.push(`universe: stale, ${(age / 60_000).toFixed(1)} min old (max 45)`);
  else notes.push(`universe ${pointer.version}: ${(age / 60_000).toFixed(1)} min old, ${pointer.events} events`);

  const rows = [...chunkRows].sort((a, b) => a.idx - b.idx);
  if (rows.length !== pointer.chunk_count || rows.some((r, i) => r.idx !== i)) {
    failures.push(`universe: ${rows.length} chunk rows for version ${pointer.version}, pointer says ${pointer.chunk_count}`);
    return { failures, notes, decoded: null };
  }
  let decoded = null;
  try { decoded = decode({ chunks: rows.map((r) => r.data), sha256: pointer.sha256 }); notes.push(`universe decodes (sha verified), ${decoded.structures?.length ?? 0} structures`); }
  catch (e) { failures.push(`universe: decode failed: ${e.message}`); }
  return { failures, notes, decoded };
}

/** edges_current rows: [{updated_at}]. Empty is a pass (caller has already established the universe is fresh). */
export function checkEdgesFresh({ rows, nowMs }) {
  if (!rows.length) return { failures: [], notes: ['no edges right now (edges_current is empty; universe fresh)'] };
  const newest = Math.max(...rows.map((r) => Date.parse(r.updated_at)));
  if (!Number.isFinite(newest)) return { failures: ['edges_current: updated_at unparseable'], notes: [] };
  const age = nowMs - newest;
  if (age > EDGES_MAX_AGE_MS) return { failures: [`edges_current: newest update ${(age / 60_000).toFixed(1)} min old (max 5)`], notes: [] };
  return { failures: [], notes: [`edges_current newest update ${(Math.max(age, 0) / 60_000).toFixed(1)} min old, ${rows.length} rows`] };
}

/** token -> fee fn | null, rebuilt from the decoded universe the same way lib/scan-run.mjs does. */
export function buildTokenFeeFn({ structures, feeSchedules }) {
  const m = new Map();
  for (const s of structures ?? []) {
    for (const l of s.legs ?? []) {
      const fn = l.fee == null ? null : feeFnFromSchedule((feeSchedules ?? [])[l.fee]);
      m.set(l.yesToken, fn); m.set(l.noToken, fn);
    }
  }
  return m;
}

/**
 * One edges_current row's edge. `logged` is its logged_edge column (pass undefined to skip that check).
 * @returns {{failures:string[], replaySkipped:boolean}}
 */
export function checkEdge(edge, { tokenFeeFn, logged } = {}) {
  const failures = [];
  const id = edge?.id ?? '(no id)';
  const fail = (m) => failures.push(`edge ${id}: ${m}`);
  if (logged !== undefined && (logged === null || typeof logged !== 'object')) fail('logged_edge is null');

  const v = validateEdge(edge);
  if (!v.ok) { fail(`schema invalid: ${v.errors.join('; ')}`); return { failures, replaySkipped: false }; }

  if (sha256(canonicalJson(edge.booksUsed)) !== edge.booksSha256) fail('booksSha256 does not match sha256(canonicalJson(booksUsed))');

  if (edge.tradable === true) {
    if (!(edge.net > 0)) fail(`tradable with net=${edge.net}`);
    if (edge.daysToResolution !== null && edge.daysToResolution <= 0) fail(`tradable with daysToResolution=${edge.daysToResolution}`);
    if (edge.reason === 'fee_unknown') fail('tradable with reason fee_unknown');
  }

  const fns = edge.legs.map((l) => tokenFeeFn?.get(l.token));
  const feeKnown = fns.every((f) => typeof f === 'function');
  if (!feeKnown) {
    if (edge.tradable === true) fail('tradable but a leg fee cannot be resolved from the stored universe');
    return { failures, replaySkipped: true };
  }
  let w = null;
  try { w = walkBasket(edge.booksUsed, edge.payout, fns, edge.maxLevels); }
  catch (e) { fail(`replay threw: ${e.message}`); return { failures, replaySkipped: false }; }
  if (!w) fail('replay: walkBasket returned null (no edge on the stored books)');
  else {
    if (Math.abs(w.shares - edge.shares) > TOL) fail(`replay shares ${w.shares} != stored ${edge.shares}`);
    if (Math.abs(w.perShareCost - edge.perShareCost) > TOL) fail(`replay perShareCost ${w.perShareCost} != stored ${edge.perShareCost}`);
  }
  return { failures, replaySkipped: false };
}

/** Every edge id with an `opened` event needs an anchor whose opened_seq is its EARLIEST opened seq. */
export function checkAnchors(events, anchors) {
  const failures = [];
  const earliest = new Map();
  for (const e of events) {
    if (e.kind !== 'opened') continue;
    const cur = earliest.get(e.edge_id);
    if (cur === undefined || Number(e.seq) < cur) earliest.set(e.edge_id, Number(e.seq));
  }
  const anchorOf = new Map(anchors.map((a) => [a.edge_id, Number(a.opened_seq)]));
  for (const [id, seq] of earliest) {
    if (!anchorOf.has(id)) failures.push(`anchor: edge ${id} has an opened event (seq ${seq}) but no edge_anchors row`);
    else if (anchorOf.get(id) !== seq) failures.push(`anchor: edge ${id} opened_seq ${anchorOf.get(id)} != earliest opened seq ${seq}`);
  }
  return { failures, notes: [`${earliest.size} edge ids with opened events checked against anchors`] };
}
