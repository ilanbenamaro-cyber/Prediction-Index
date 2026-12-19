// lib/verify-calibration-checks.mjs — pure checks behind scripts/gates/verify-calibration.mjs (no I/O).
// Each returns { failures: string[], notes: string[] }. A green gate proves only what it asserts (D20).
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/edges/detect.js';
import { aggregateSamples, buildBins, binKey, binsVersionOf } from '../core/calibration/bins.js';
import { categoryOfTags, ownerKnobs, SIGNAL_ONLY_KNOBS, CONFIG } from '../core/calibration/category.js';
import { walkSide, sideAgreesWithBin, nearBinMean } from '../core/calibration/signal.js';
import { validateSignal } from '../core/calibration/validate.js';
import { feeFnFromSchedule, FEE_MODEL } from './ingest/fees.mjs';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const TOL = 1e-6;
const aggKey = (a) => `${binKey(a.category, a.band, a.horizon)}|${a.split}`;

/** Hashed knob keys whose values differ between two knobs records (canonical JSON; absent == undefined). */
export function knobDiff(a, b) {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...keys].filter((k) => canonicalJson(a?.[k] ?? null) !== canonicalJson(b?.[k] ?? null)).sort();
}

/**
 * Stored latest bins must equal a rebuild from the RPC aggregates (same version => same bins).
 * One exception, reported loudly as a note, never silently: the code's hashed knobs differ from the stored bins'
 * knobs ONLY in signal-only knobs (SIGNAL_ONLY_KNOBS — buildBins never reads them), and the stored version
 * reproduces exactly from the aggregates under its own stored knobs. The bins are then the same bins; only the next
 * build's version moves. Any other mismatch fails.
 */
export function checkBinsVersion({ latest, aggs }, cfg = CONFIG) {
  if (!latest) return { failures: ['bins: no calibration_bins row'], notes: [] };
  const { version, bins } = buildBins(aggs, cfg);
  const failures = [], notes = [];
  if (version !== latest.version) {
    const drift = latest.config ? knobDiff(latest.config, ownerKnobs(cfg)) : null;
    const signalOnly = drift && drift.length > 0 && drift.every((k) => SIGNAL_ONLY_KNOBS.includes(k));
    if (signalOnly && binsVersionOf(aggs, latest.config) === latest.version) {
      notes.push(`KNOB DRIFT: code knobs differ from stored bins ${latest.version} in signal-only knob(s) ${drift.join(', ')} `
        + `(stored ${drift.map((k) => JSON.stringify(latest.config[k] ?? null)).join(', ')}); the stored version reproduces from the aggregates `
        + `under its stored knobs; the next bins build will be version ${version}`);
    } else {
      failures.push(`bins: stored latest ${latest.version} != rebuild from aggregates ${version}`
        + (drift?.length ? ` (knobs differ: ${drift.join(', ')})` : ''));
    }
  }
  const stored = latest.bins instanceof Map ? [...latest.bins.values()] : latest.bins ?? [];
  for (const b of stored) if (b.status !== 'live' && b.rate != null) failures.push(`bins: ${b.key} is ${b.status} but shows a rate`);
  const live = bins.filter((b) => b.status === 'live').length;
  return { failures, notes: [`bins ${latest.version}: ${live} live / ${bins.length}`, ...notes] };
}

/** RPC aggregates == JS aggregates over every sample (exact integers). */
export function checkAggregates(rpcAggs, samples) {
  const js = new Map(aggregateSamples(samples).map((a) => [aggKey(a), a]));
  const db = new Map(rpcAggs.map((a) => [aggKey(a), a]));
  const failures = [];
  for (const k of new Set([...js.keys(), ...db.keys()])) {
    const a = js.get(k), b = db.get(k);
    if (!a || !b) { failures.push(`aggregates: ${k} only in ${a ? 'samples' : 'RPC'}`); continue; }
    for (const f of ['n', 'k', 'sumPriceMicros']) if (Number(a[f]) !== Number(b[f])) failures.push(`aggregates: ${k} ${f} samples=${a[f]} rpc=${b[f]}`);
  }
  return { failures, notes: [`${db.size} aggregate rows match ${samples.length} samples`] };
}

export function checkCounts({ exact, paged, stored }) {
  const failures = [];
  if (exact !== paged) failures.push(`samples: count:'exact' ${exact} != paged ${paged}`);
  if (stored != null && stored !== exact) failures.push(`samples: latest bins sample_count ${stored} != ${exact} (bins not rebuilt after the last write?)`);
  return { failures, notes: [] };
}

/** Every sample's market has a ledger row, and every category equals the CURRENT mapping of its stored tags. */
export function checkCategories(ledger, samples) {
  const byId = new Map(ledger.map((r) => [String(r.market_id), r]));
  const failures = [];
  let drift = 0;
  for (const r of ledger) {
    const c = categoryOfTags(r.tags).category;
    if (c !== r.category) drift++;
  }
  if (drift) failures.push(`categories: ${drift} ledger rows disagree with the current tag mapping (run calibration-backfill --recategorize)`);
  let orphan = 0, mismatch = 0;
  for (const s of samples) {
    const l = byId.get(String(s.marketId));
    if (!l) orphan++;
    else if (l.category !== s.category) mismatch++;
  }
  if (orphan) failures.push(`categories: ${orphan} samples have no ledger row`);
  if (mismatch) failures.push(`categories: ${mismatch} samples disagree with their ledger category`);
  return { failures, notes: [`${ledger.length} ledger rows, ${samples.length} samples`] };
}

/** The stored universe's cal must point at a stored bins version whose live keys are exactly cal.liveBins. */
export function checkUniverseCal(cal, binsOfVersion, calSuppressed = null) {
  if (!cal && calSuppressed) {
    return { failures: [], notes: [`universe calibration SUPPRESSED (${calSuppressed.reason}): bins ${calSuppressed.binsVersion} built ${calSuppressed.binsBuiltAt ?? 'unknown'}`] };
  }
  if (!cal) return { failures: [], notes: ['universe carries no calibration candidates (no bins, or CALIBRATION_SCAN off)'] };
  if (!binsOfVersion) return { failures: [`universe cal: bins version ${cal.binsVersion} is not stored`], notes: [] };
  const live = [...binsOfVersion.bins.values()].filter((b) => b.status === 'live').map((b) => b.key).sort();
  const got = Object.keys(cal.liveBins ?? {}).sort();
  const failures = JSON.stringify(live) === JSON.stringify(got) ? [] : [`universe cal: live bins ${got.length} != stored live ${live.length} for ${cal.binsVersion}`];
  return { failures, notes: [`universe cal: ${cal.candidates?.length ?? 0} candidates on bins ${cal.binsVersion}`] };
}

/** One calibration_current signal: schema, hash, replay from its own books + bin + feeInfo, live bin at its version.
 *  @param {object} s @param {{ binsOfVersion?: any, rowId?: string }} [opts] */
export function checkSignal(s, { binsOfVersion, rowId } = {}) {
  const failures = [];
  const fail = (m) => failures.push(`signal ${s?.id ?? '(no id)'}: ${m}`);
  if (rowId !== undefined && rowId !== s?.id) fail(`row id ${rowId} != signal.id`);
  const v = validateSignal(s);
  if (!v.ok) { fail(`schema invalid: ${v.errors.join('; ')}`); return { failures }; }
  if (sha256(canonicalJson(s.booksUsed)) !== s.booksSha256) fail('booksSha256 does not match sha256(canonicalJson(booksUsed))');
  const stored = binsOfVersion?.bins?.get(s.binKey);
  if (!binsOfVersion) fail(`bins version ${s.binsVersion} is not stored`);
  else if (!stored || stored.status !== 'live') fail(`bin ${s.binKey} is not live in ${s.binsVersion}`);
  else if (stored.rate !== s.bin.rate || stored.lo !== s.bin.lo || stored.hi !== s.bin.hi) fail(`bin stats differ from stored ${s.binsVersion}`);
  if (stored && !sideAgreesWithBin(s.side, stored)) fail(`side ${s.side} is opposite bin ${s.binKey} direction ${stored.direction ?? 'none'} (direction guard)`);
  // price-gap guard (PR 1.11): every walked level's implied YES must sit within maxGapFromBinMean of the bin mean
  const gapBin = stored ?? s.bin;
  for (const lv of s.booksUsed?.[0] ?? []) {
    const p = Number(lv.price);
    const impliedYes = s.side === 'YES' ? p : Math.round((1 - p) * 1e6) / 1e6;
    if (!nearBinMean(impliedYes, gapBin)) {
      fail(`level ${lv.price} implies YES ${impliedYes}, more than maxGapFromBinMean ${CONFIG.maxGapFromBinMean} from bin ${s.binKey} mean ${gapBin?.meanPrice ?? 'none'} (price-gap guard)`);
      break;
    }
  }
  const feeFn = feeFnFromSchedule(s.feeInfo);
  if (typeof feeFn !== 'function') { fail('feeInfo does not resolve to a known fee (a signal must never exist without one)'); return { failures }; }
  // fee rule version (PR 4.2): replay under the rule the signal was computed under (feeModel present = worst of two)
  const topUp = s.feeModel === FEE_MODEL;
  if (s.feeModel !== undefined && !topUp) fail(`unknown feeModel ${s.feeModel}`);
  const w = walkSide({ ladder: s.booksUsed[0], side: s.side, band: s.band, bin: s.bin, feeFn, topUp });
  if (!w) fail('replay: no edge on the stored books');
  else {
    const fields = ['shares', 'perShareCost', 'perShareFee', 'evPerShare', 'edgeAtBound', ...(topUp ? ['evUsdcFee', 'evShareFee', 'buyShares'] : [])];
    for (const f of fields) {
      if (Math.abs(w[f] - s[f]) > TOL) fail(`replay ${f} ${w[f]} != stored ${s[f]}`);
    }
    if (w.levels.length !== s.booksUsed[0].length) fail('replay walked a different number of levels than stored');
  }
  const belowMin = s.minOrderShares != null && s.shares < s.minOrderShares;
  if (s.tradable !== !belowMin) fail(`tradable=${s.tradable} but belowMin=${belowMin}`);
  if (s.reason !== (belowMin ? 'below_min_order' : null)) fail(`reason ${s.reason} inconsistent with size/min order`);
  return { failures };
}

/** Every opened signal id has an anchor at its EARLIEST opened seq, carrying a bins_version. */
export function checkCalAnchors(events, anchors) {
  const failures = [];
  const earliest = new Map();
  for (const e of events) {
    if (e.kind !== 'opened') continue;
    const cur = earliest.get(e.signal_id);
    if (cur === undefined || Number(e.seq) < cur) earliest.set(e.signal_id, Number(e.seq));
  }
  const by = new Map(anchors.map((a) => [a.signal_id, a]));
  for (const [id, seq] of earliest) {
    const a = by.get(id);
    if (!a) failures.push(`anchor: signal ${id} opened (seq ${seq}) but has no anchor`);
    else if (Number(a.opened_seq) !== seq) failures.push(`anchor: signal ${id} opened_seq ${a.opened_seq} != earliest ${seq}`);
    else if (!a.bins_version) failures.push(`anchor: signal ${id} has no bins_version`);
  }
  return { failures, notes: [`${earliest.size} opened signal ids checked against anchors`] };
}

export function summaryLine({ failures, signals, samples, version }) {
  const tail = `${signals} signals, ${samples} samples, bins v${version ?? 'none'}`;
  return failures.length ? `FAIL (${failures.length} check(s) failed; ${tail})` : `PASS (${tail})`;
}

/**
 * Cross-check (design §7): our own settled record vs the calibration outcome parser on gamma's data for the same
 * event. resolved_outcome is per rung ({threshold, outcome:'Yes'|'No'}) with no market id, so the comparison is
 * of Yes/No COUNTS over the event's cleanly resolved Yes/No markets. Not comparable (different leg counts, no
 * clean legs) is reported, never guessed.
 * @returns {{status:'agree'|'disagree'|'not_comparable', ours:{yes:number,no:number}, parsed:{yes:number,no:number}}}
 */
export function crosscheckEvent(resolvedOutcome, gammaMarkets, outcomeOf, isYesNoExact) {
  const ours = { yes: 0, no: 0 };
  for (const r of resolvedOutcome ?? []) { if (r.outcome === 'Yes') ours.yes++; else if (r.outcome === 'No') ours.no++; }
  const parsed = { yes: 0, no: 0 };
  for (const m of gammaMarkets ?? []) {
    if (!isYesNoExact(m.outcomes)) continue;
    const o = outcomeOf(m);
    if (o === 1) parsed.yes++; else if (o === 0) parsed.no++;
  }
  const total = (x) => x.yes + x.no;
  if (total(ours) === 0 || total(parsed) !== total(ours)) return { status: 'not_comparable', ours, parsed };
  return { status: ours.yes === parsed.yes ? 'agree' : 'disagree', ours, parsed };
}
