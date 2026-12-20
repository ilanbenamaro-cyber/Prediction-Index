// lib/record-chain.mjs — pure helpers over signal_scores rows (no I/O), split out of lib/record-store.mjs in PR 6.1 so
// the pure view model (lib/record-format.mjs) and the static public pages that read its constants never import the
// service-role store. lib/record-store.mjs re-exports both for its callers.

/** The identity of a score chain: one live row per (kind, signal, basis). */
export const scoreKey = (kind, signalId, basis) => `${kind}|${signalId}|${basis}`;

/**
 * Chain tails of raw signal_scores rows (pure): the row per key that no other row supersedes. Shared by
 * readLiveScores and scripts/gates/verify-scores.mjs. A key with two tails is reported in `duplicates`, not dropped.
 * @param {{id:number|string, kind:string, signal_id:string, basis:string, supersedes:number|string|null}[]} rows
 * @returns {{tails: Map<string, any>, duplicates: {key:string, ids:number[]}[]}}
 */
export function chainTails(rows) {
  const superseded = new Set(rows.filter((r) => r.supersedes != null).map((r) => Number(r.supersedes)));
  const tails = new Map();
  const dup = new Map();
  for (const r of rows) {
    const id = Number(r.id);
    if (superseded.has(id)) continue;
    const key = scoreKey(r.kind, r.signal_id, r.basis);
    if (tails.has(key)) {
      if (!dup.has(key)) dup.set(key, [Number(tails.get(key).id)]);
      dup.get(key).push(id);
      continue;
    }
    tails.set(key, r);
  }
  return { tails, duplicates: [...dup].map(([key, ids]) => ({ key, ids })) };
}
