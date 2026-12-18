// scripts/dry/measure-track-record.mjs — READ-ONLY yardstick for the /track-record read (ruling R10, migration 0024):
// bytes and time of the OLD read (full score rows + the whole event log) against the NEW read (light score rows +
// signal_score_display + record_counts()), both through the app's own lib/ functions over a metered fetch; the size
// of the cached page entry (Next's data cache refuses items over 2 MB); and model parity: the page model built from the
// new inputs must equal the one built from the old read.
//
//   node scripts/dry/measure-track-record.mjs [--prod]
//
// Before 0024 is applied on the target, the display rows and the counts are SIMULATED from the old read (buildDisplay /
// recordCounts, the same functions the scorer and the RPC's JS twin use) and their response size is the JSON PostgREST
// would return for them; the run says so. Writes are impossible: the fetch throws on anything but GET/HEAD or a POST to
// the read-only record_counts RPC (assertReadOnly). Exit 1 on a parity mismatch or a read error, else 0.
import { gzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { resolveTarget } from '../operator-env.mjs';
import { assertReadOnly } from './egress-math.mjs';
import { readTrackRecordEvents, SCORE_LIGHT_COLS } from '../../lib/record-page-read.mjs';
import { keysetAll, readDisplays, readRecordCounts, planDisplayBackfill, BACKFILL_LIMIT } from '../../lib/record-display-store.mjs';
import { buildDisplay, recordCounts } from '../../lib/record-display.mjs';
import { buildTrackRecord, trackRecordPage } from '../../lib/record-format.mjs';

const { url, serviceKey, banner } = resolveTarget(process.argv.slice(2));
console.log(banner.replace(/ · links → .*/, ''));

const meter = { bytes: 0, gzip: 0, reqs: 0 };
const metered = async (input, init = {}) => {
  const target = typeof input === 'string' ? input : input.url;
  assertReadOnly(String(init.method ?? input.method ?? 'GET').toUpperCase(), target, ['record_counts']);
  const res = await fetch(input, init);
  const buf = Buffer.from(await res.arrayBuffer());
  meter.bytes += buf.length; meter.gzip += buf.length ? gzipSync(buf).length : 0; meter.reqs++;
  return new Response([204, 205, 304].includes(res.status) ? null : buf, { status: res.status, statusText: res.statusText, headers: res.headers });
};
const client = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: metered } });

async function measure(name, fn) {
  Object.assign(meter, { bytes: 0, gzip: 0, reqs: 0 });
  const t0 = Date.now();
  const value = await fn();
  const r = { name, bytes: meter.bytes, gzip: meter.gzip, reqs: meter.reqs, ms: Date.now() - t0 };
  return { value, r };
}
const mib = (b) => `${(b / 1048576).toFixed(2)} MiB`;
const kib = (b) => `${(b / 1024).toFixed(1)} KiB`;
const sized = (o) => { const s = JSON.stringify(o); return { bytes: Buffer.byteLength(s), gzip: gzipSync(s).length }; };

let failed = false;
const lines = [];

// 1. before: the old read
const before = await measure('old read (scores with legs + event logs)', () => readTrackRecordEvents(client));
const old = before.value;
lines.push(before.r);
const oldModel = buildTrackRecord({ scores: old.scores, logs: old.logs });

// 2. after: light scores (real) + displays + counts (real if 0024 is applied, else simulated from the old read)
const light = await measure('new: signal_scores light', () => keysetAll(client, 'signal_scores', 'id', SCORE_LIGHT_COLS));
lines.push(light.r);
const logOf = new Map(old.logs.map((l) => [`${l.kind}|${l.signalId}`, l]));
const payloadOf = (r) => logOf.get(`${r.kind}|${r.signal_id}`)?.events.find((e) => e.seq === Number(r.event_seq))?.payload ?? null;
const simDisplays = new Map(old.scores.map((r) => [Number(r.id), buildDisplay(r, payloadOf(r))]));

let displays, displaysSimulated = false;
try {
  const d = await measure('new: signal_score_display', () => readDisplays(client));
  displays = d.value; lines.push(d.r);
} catch (e) {
  if (!e?.displayMissing) throw e;
  displaysSimulated = true;
  displays = simDisplays;
  const s = sized([...simDisplays].map(([score_id, display]) => ({ score_id, display })));
  lines.push({ name: 'new: signal_score_display (SIMULATED: 0024 not applied)', ...s, reqs: Math.ceil(simDisplays.size / 1000), ms: null });
}
let counts, countsSimulated = false;
try {
  const c = await measure('new: record_counts()', () => readRecordCounts(client));
  counts = c.value; lines.push(c.r);
} catch (e) {
  if (!e?.displayMissing) throw e;
  countsSimulated = true;
  counts = recordCounts(old.logs, old.scores, new Set(displays.keys()));
  const s = sized([{ edge_open: counts.edgeOpen, calibration_open: counts.calibrationOpen, not_counted_logged: counts.notCountedLogged,
    missing_display: counts.missingDisplay, counted_anchor_keys: counts.countedAnchorKeys }]);
  lines.push({ name: 'new: record_counts() (SIMULATED: 0024 not applied)', ...s, reqs: 1, ms: null });
}

// 3. parity: the model from the new inputs equals the old one (rows scored between the two reads aside)
const oldIds = new Set(old.scores.map((r) => Number(r.id)));
const newModel = buildTrackRecord({ scores: light.value.filter((r) => oldIds.has(Number(r.id))), displays, counts });
const strip = ({ missingDisplay, ...rest }) => rest;
const parity = isDeepStrictEqual(strip(newModel), strip(oldModel));
if (!parity) {
  failed = true;
  for (const k of Object.keys(strip(oldModel))) {
    if (!isDeepStrictEqual(newModel[k], oldModel[k])) console.log(`  PARITY MISMATCH in ${k}`);
  }
}
if (!displaysSimulated) {
  const stale = [...displays].filter(([id, d]) => oldIds.has(id) && !isDeepStrictEqual(d, simDisplays.get(id))).length;
  if (stale) { failed = true; console.log(`  ${stale} stored display row(s) differ from buildDisplay of the old read`); }
}

// 4. the cached entry (one page of each table) against the 2 MB limit
let maxEntry = { bytes: 0, gzip: 0 };
const pages = Math.max(1, Math.ceil(newModel.scored.length / 50));
const npages = Math.max(1, Math.ceil(newModel.notCounted.length / 50));
for (let p = 1; p <= pages; p++) {
  const e = sized(trackRecordPage(newModel, p, 1, { asOf: new Date().toISOString(), source: 'display' }));
  if (e.bytes > maxEntry.bytes) maxEntry = e;
}
for (let np = 1; np <= npages; np++) {
  const e = sized(trackRecordPage(newModel, 1, np, { asOf: new Date().toISOString(), source: 'display' }));
  if (e.bytes > maxEntry.bytes) maxEntry = e;
}
const firstEntry = sized(trackRecordPage(newModel, 1, 1, { asOf: new Date().toISOString(), source: 'display' }));

// 5. the /api/score back-fill's read half (no writes), worst case = no display rows yet (an empty table is simulated
//    when 0024 is absent): its bytes and time against the run's 50 s budget
const emptyDisplay = { select() { return this; }, gt() { return this; }, order() { return this; }, in() { return this; },
  limit() { return Promise.resolve({ data: [], error: null }); }, then(res, rej) { return Promise.resolve({ data: [], error: null }).then(res, rej); } };
const bfClient = displaysSimulated ? { from: (t) => (t === 'signal_score_display' ? emptyDisplay : client.from(t)), rpc: client.rpc.bind(client) } : client;
const bf = await measure(`/api/score back-fill read (${BACKFILL_LIMIT} rows${displaysSimulated ? ', empty display table simulated' : ''})`, () => planDisplayBackfill({}, bfClient));
lines.push(bf.r);
const bfBad = bf.value.rows.filter((r) => !isDeepStrictEqual(r.display, simDisplays.get(r.score_id))).length;
if (bfBad) { failed = true; console.log(`  ${bfBad} back-fill display row(s) differ from buildDisplay of the full payload`); }

console.log(`\n${'read'.padEnd(58)}${'decoded'.padStart(12)}${'gzip'.padStart(12)}${'reqs'.padStart(6)}${'ms'.padStart(8)}`);
for (const l of lines) console.log(`${l.name.padEnd(58)}${mib(l.bytes).padStart(12)}${mib(l.gzip).padStart(12)}${String(l.reqs).padStart(6)}${String(l.ms ?? '-').padStart(8)}`);
const after = lines.filter((l) => l.name.startsWith('new:'));
console.log(`back-fill: ${bf.value.rows.length} row(s) planned of ${bf.value.missing} missing, ${mib(bf.r.bytes)} decoded, ${bf.r.ms} ms; rows equal buildDisplay of the full payload: ${bfBad ? 'NO' : 'yes'}`);
const sum = (xs, k) => xs.reduce((n, x) => n + (x[k] ?? 0), 0);
console.log(`\nBEFORE per view: ${mib(before.r.bytes)} decoded (${mib(before.r.gzip)} gzip), ${before.r.ms} ms, ${before.r.reqs} requests`);
console.log(`AFTER  per cache miss: ${mib(sum(after, 'bytes'))} decoded (${mib(sum(after, 'gzip'))} gzip), ${sum(after, 'ms')} ms measured`
  + `${displaysSimulated || countsSimulated ? ' (display rows / counts simulated: their time is not measured)' : ''}; at most 1 miss per 5 min per page`);
console.log(`cached entry (p=1): ${kib(firstEntry.bytes)} · largest page entry: ${kib(maxEntry.bytes)} (Next data-cache limit 2048 KiB)`);
console.log(`model parity (new inputs vs old read): ${parity ? 'EQUAL' : 'MISMATCH'} · ${old.scores.length} score rows, ${old.logs.length} signal logs`
  + ` · counts: open ${counts.edgeOpen}/${counts.calibrationOpen}, not counted ${counts.notCountedLogged}, missing display ${counts.missingDisplay}`);
process.exit(failed ? 1 : 0);
