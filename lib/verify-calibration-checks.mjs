// lib/verify-calibration-checks.mjs — pure checks behind scripts/gates/verify-calibration.mjs (no I/O).
// Each returns { failures: string[], notes: string[] }. A green gate proves only what it asserts (D20).
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/edges/detect.js';
import {
  aggregateSamples, buildBins, binKey, binsVersionOf, aggregateSamplesV2, buildBinsV2, binsVersionOfV2, planOfStoredBins, binFlips,
} from '../core/calibration/bins.js';
import { categoryOfTags, ownerKnobs, SIGNAL_ONLY_KNOBS, CONFIG, CONFIG_V1, isV2Knobs, ratingConfigOf } from '../core/calibration/category.js';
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
 * v2 bins (stored config has a 2.x methodologyVersion): rebuilt from the v2 RPC aggregates (`aggsV2`) under the code
 * config and the status plan the stored bins carry (statusBasis; held statuses are taken from the stored bins and
 * checked against the previous build by checkStatusPlan). v1 bins: rebuilt from the v1 aggregates (`aggs`) under the
 * frozen v1 knobs (config-v1.json).
 * One exception, reported loudly as a note, never silently: the code's hashed knobs differ from the stored bins'
 * knobs ONLY in signal-only knobs (SIGNAL_ONLY_KNOBS — buildBins never reads them), and the stored version
 * reproduces exactly from the aggregates under its own stored knobs. The bins are then the same bins; only the next
 * build's version moves. Any other mismatch fails.
 */
export function checkBinsVersion({ latest, aggs, aggsV2 = null }, cfg = null) {
  if (!latest) return { failures: ['bins: no calibration_bins row'], notes: [] };
  const v2 = isV2Knobs(latest.config);
  const failures = [], notes = [];
  let version, bins, reproduce;
  if (v2) {
    const c = cfg ?? CONFIG;
    if (!aggsV2) return { failures: [`bins: latest ${latest.version} is calibration v2 but the v2 RPC aggregates are unavailable (apply migration 0032)`], notes: [] };
    const plan = planOfStoredBins(latest);
    if (!plan.mode) return { failures: [`bins: latest ${latest.version}: ${plan.error}`], notes: [] };
    ({ version, bins } = buildBinsV2(aggsV2, c, plan));
    reproduce = () => binsVersionOfV2(aggsV2, latest.config, plan);
    notes.push(`bins ${latest.version}: calibration v2 (${latest.config.methodologyVersion}), status ${plan.mode}`);
  } else {
    const c = cfg ?? CONFIG_V1;
    ({ version, bins } = buildBins(aggs, c));
    reproduce = () => binsVersionOf(aggs, latest.config);
    notes.push(`bins ${latest.version}: calibration v1 (pre-0032 build)`);
  }
  if (version !== latest.version) {
    const knobsNow = ownerKnobs(cfg ?? (v2 ? CONFIG : CONFIG_V1));
    const drift = latest.config ? knobDiff(latest.config, knobsNow) : null;
    const signalOnly = drift && drift.length > 0 && drift.every((k) => SIGNAL_ONLY_KNOBS.includes(k));
    if (signalOnly && reproduce() === latest.version) {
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

/**
 * v2 status rule (design note §4.1) on the latest bins vs the build before it (by built_at):
 *  review   — built on the 1st (UTC), prior built under the same methodology version;
 *  held     — NOT built on the 1st, same methodology prior, and every bin's status + direction equals the prior's
 *             (a key the prior lacked must be collecting);
 *  baseline — no prior, or the prior was built under another methodology version.
 * Not a v2 latest -> nothing to check.
 */
export function checkStatusPlan(latest, previous) {
  if (!latest || !isV2Knobs(latest.config)) return { failures: [], notes: [] };
  const plan = planOfStoredBins(latest);
  if (!plan.mode) return { failures: [`status: ${plan.error}`], notes: [] };
  const failures = [];
  const day1 = new Date(Date.parse(latest.builtAt)).getUTCDate() === 1;
  const sameMethod = previous && previous.config?.methodologyVersion === latest.config.methodologyVersion;
  if (plan.mode === 'baseline' && sameMethod) failures.push(`status: ${latest.version} is a baseline build but the previous bins ${previous.version} share methodology ${latest.config.methodologyVersion}`);
  if (plan.mode !== 'baseline' && !sameMethod) failures.push(`status: ${latest.version} is a ${plan.mode} build without a previous bins row of methodology ${latest.config.methodologyVersion}`);
  if (plan.mode === 'review' && !day1) failures.push(`status: ${latest.version} reviewed statuses but was built ${latest.builtAt} (not the 1st, UTC)`);
  if (plan.mode === 'held' && day1) failures.push(`status: ${latest.version} held statuses but was built on the 1st (${latest.builtAt}): the monthly review was skipped`);
  if (plan.mode === 'held' && sameMethod) {
    const prev = new Map((previous.bins instanceof Map ? [...previous.bins.values()] : previous.bins ?? []).map((b) => [b.key, b]));
    let moved = 0;
    for (const [key, h] of plan.held) {
      const p = prev.get(key);
      const want = { status: p?.status ?? 'collecting', direction: p?.status === 'live' ? (p?.direction ?? null) : null };
      const got = { status: h.status, direction: h.status === 'live' ? h.direction : null };
      if (want.status !== got.status || want.direction !== got.direction) {
        moved++;
        if (moved <= 5) failures.push(`status: held bin ${key} is ${got.status}/${got.direction} but the previous build had ${want.status}/${want.direction}`);
      }
    }
    if (moved > 5) failures.push(`status: … ${moved} held bins differ from the previous build in all`);
  }
  return { failures, notes: [`status ${plan.mode} (built ${latest.builtAt}; previous ${previous?.version ?? 'none'})`] };
}

/**
 * The flip rows stored for the latest v2 bins version equal the flips implied by (previous -> latest): a baseline
 * build logs one row per live bin, a review build one row per live-ness change, a held build none.
 */
export function checkFlips(latest, previous, flipRows) {
  if (!latest || !isV2Knobs(latest.config)) return { failures: [], notes: [] };
  const plan = planOfStoredBins(latest);
  if (!plan.mode) return { failures: [], notes: [] }; // checkStatusPlan reports it
  const list = latest.bins instanceof Map ? [...latest.bins.values()] : latest.bins ?? [];
  const sameMethod = previous && previous.config?.methodologyVersion === latest.config.methodologyVersion;
  const want = binFlips(sameMethod ? previous : null, list, plan.mode);
  const fmt = (f) => `${f.binKey}:${f.oldStatus ?? 'null'}->${f.newStatus}:${f.reason}`;
  const wantSet = new Set(want.map(fmt));
  const gotSet = new Set((flipRows ?? []).map((r) => fmt({ binKey: r.bin_key, oldStatus: r.old_status, newStatus: r.new_status, reason: r.reason })));
  const failures = [];
  for (const f of wantSet) if (!gotSet.has(f)) failures.push(`flips: ${latest.version} is missing flip ${f}`);
  for (const f of gotSet) if (!wantSet.has(f)) failures.push(`flips: ${latest.version} has an unexpected flip ${f}`);
  for (const r of flipRows ?? []) if (r.bins_version !== latest.version) failures.push(`flips: row ${r.id} belongs to ${r.bins_version}, not ${latest.version}`);
  return { failures, notes: [`flips: ${gotSet.size} row(s) for ${latest.version} (${plan.mode})`] };
}

/**
 * The monthly review must not be missed silently (parent ruling 2026-12-18): from the 2nd of a month 06:00 UTC on,
 * when the latest bins are v2 AND a v2 bins row existed before this month began (so a review was due on the 1st),
 * at least one v2 bins row must have been built on the 1st (UTC) of this month. Otherwise RED.
 * @param {{now:number, latestIsV2:boolean, v2BeforeMonth:boolean, reviewBuilds:{version:string, built_at:string}[]}} a
 */
export function checkMonthlyReview({ now, latestIsV2, v2BeforeMonth, reviewBuilds }) {
  const d = new Date(now);
  const monthStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const deadline = monthStart + 30 * 3_600_000; // the 2nd, 06:00 UTC
  const day1 = new Date(monthStart).toISOString().slice(0, 10);
  if (!latestIsV2) return { failures: [], notes: ['monthly review: not checked (latest bins are calibration v1)'] };
  if (now < deadline) return { failures: [], notes: [`monthly review: the ${day1} review is not due until ${new Date(deadline).toISOString()}`] };
  if (!v2BeforeMonth) return { failures: [], notes: [`monthly review: calibration v2 began after ${day1}; the first review is due on the next 1st`] };
  const ok = (reviewBuilds ?? []).filter((r) => {
    const t = Date.parse(r.built_at);
    return t >= monthStart && t < monthStart + 86_400_000;
  });
  if (!ok.length) return { failures: [`monthly review: no calibration v2 bins build on ${day1} (UTC): the monthly status review was missed; statuses stay held until a build on a 1st`], notes: [] };
  return { failures: [], notes: [`monthly review: ${ok.length} build(s) on ${day1} (${ok.map((r) => r.version).join(', ')})`] };
}

/** v2 RPC aggregates == the JS twin over every sample (exact integers, every field, every split). */
export function checkAggregatesV2(rpcAggsV2, samples, cfg = CONFIG) {
  const fields = ['n', 'k', 'sumPriceMicros', 'clusters', 'sumM2', 'sumK2', 'sumMK'];
  const js = new Map(aggregateSamplesV2(samples, cfg).map((a) => [aggKey(a), a]));
  const db = new Map(rpcAggsV2.map((a) => [aggKey(a), a]));
  const failures = [];
  for (const k of new Set([...js.keys(), ...db.keys()])) {
    const a = js.get(k), b = db.get(k);
    if (!a || !b) { failures.push(`aggregates v2: ${k} only in ${a ? 'samples (JS)' : 'RPC'}`); continue; }
    for (const f of fields) if (Number(a[f]) !== Number(b[f])) failures.push(`aggregates v2: ${k} ${f} js=${a[f]} rpc=${b[f]}`);
  }
  return { failures, notes: [`v2: ${db.size} RPC aggregate rows match the JS twin over ${samples.length} samples`] };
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
  // rate with the bins version's own bands + price-gap rule (v1: 1¢ from the mean; v2: ½ band width)
  const cfg = ratingConfigOf(binsOfVersion?.config);
  if (s.band >= cfg.bands.length - 1) fail(`band ${s.band} is not a band of bins ${s.binsVersion} (${cfg.bands.length - 1} bands)`);
  const gapRule = (cfg.maxGapBandFraction != null ? `${cfg.maxGapBandFraction} × band width` : `maxGapFromBinMean ${cfg.maxGapFromBinMean}`)
    + (cfg.tailExclusion ? ` (or in an excluded tail ≤ ${cfg.tailExclusion.atOrBelow} / ≥ ${cfg.tailExclusion.atOrAbove})` : '');
  const gapBin = stored ?? s.bin;
  for (const lv of s.booksUsed?.[0] ?? []) {
    const p = Number(lv.price);
    const impliedYes = s.side === 'YES' ? p : Math.round((1 - p) * 1e6) / 1e6;
    let near = false;
    try { near = nearBinMean(impliedYes, gapBin, cfg, s.band); } catch { near = false; }
    if (!near) {
      fail(`level ${lv.price} implies YES ${impliedYes}, more than ${gapRule} from bin ${s.binKey} mean ${gapBin?.meanPrice ?? 'none'} (price-gap guard)`);
      break;
    }
  }
  const feeFn = feeFnFromSchedule(s.feeInfo);
  if (typeof feeFn !== 'function') { fail('feeInfo does not resolve to a known fee (a signal must never exist without one)'); return { failures }; }
  // fee rule version (PR 4.2): replay under the rule the signal was computed under (feeModel present = worst of two);
  // bins version (PR 4.1): under that version's bands, gap rule and tails (cfg). Four combinations, one walk.
  const topUp = s.feeModel === FEE_MODEL;
  if (s.feeModel !== undefined && !topUp) fail(`unknown feeModel ${s.feeModel}`);
  let w = null;
  try { w = walkSide({ ladder: s.booksUsed[0], side: s.side, band: s.band, bin: s.bin, feeFn, cfg, topUp }); } catch (e) { fail(`replay threw: ${e.message}`); return { failures }; }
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
