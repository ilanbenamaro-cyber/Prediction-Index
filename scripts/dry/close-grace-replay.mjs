// scripts/dry/close-grace-replay.mjs — READ-ONLY proof + estimate for the close grace (plan R2, PR 2.1).
//
//   node scripts/dry/close-grace-replay.mjs [--prod] [--hours 48] [--warmup 24] [--json <file>] [--dump <file>]
//
// Reads the last (warmup + hours) of edge_events and calibration_events (seq, id, kind, at and only the diff fields of
// the payload, via JSON paths: never booksUsed) plus the anchors, rebuilds each id's per-scan presence and replays it
// through the old diff (close on the first miss, 25 % resize) and the new one (grace 2, 25 % edges / 50 % calibration)
// (lib/close-grace-replay.mjs). Prints events/day recorded vs old replay vs new replay over the measured `hours`, and,
// for every id whose FIRST EVER opened (its anchor) is inside the read range, whether the first counted moment
// (qualifyingEvent: time + payload) is identical between old and new (and recorded vs old, the reconstruction check).
// Only GET requests (a fetch guard throws on anything else). Exit 1 if any first counted moment differs old vs new.
import { writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { resolveTarget } from '../operator-env.mjs';
import { LOGGED_DIFF_FIELDS } from '../../lib/signal-log-store.mjs';
import { proveKind } from '../../lib/close-grace-replay.mjs';

const { rest, url, serviceKey, banner } = resolveTarget(process.argv.slice(2));
const opt = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : d; };
const HOURS = Number(opt('--hours', 48));
const WARMUP = Number(opt('--warmup', 24));
const JSON_OUT = opt('--json', null);
console.log(`[close-grace-replay] ${banner.replace(/ · links → .*/, '')} · READ-ONLY · measured ${HOURS} h after ${WARMUP} h warm-up`);

const readOnlyFetch = (input, init = {}) => {
  const method = String(init.method ?? input?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') throw new Error(`close-grace-replay is read-only: refused ${method}`);
  return fetch(input, init);
};
const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: readOnlyFetch } });
const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

const KINDS = [
  { kind: 'edge', events: 'edge_events', anchors: 'edge_anchors', idCol: 'edge_id', payloadCol: 'edge' },
  { kind: 'calibration', events: 'calibration_events', anchors: 'calibration_anchors', idCol: 'signal_id', payloadCol: 'signal' },
];

/** Smallest seq with at >= sinceIso, by binary search on the primary key (no `at` index needed). */
async function firstSeqSince(table, sinceIso) {
  const max = ok(await db.from(table).select('seq, at').order('seq', { ascending: false }).limit(1))[0];
  if (!max || max.at < sinceIso) return null;
  let lo = 1, hi = Number(max.seq);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const r = ok(await db.from(table).select('seq, at').lte('seq', mid).order('seq', { ascending: false }).limit(1))[0];
    if (!r || r.at < sinceIso) lo = mid + 1; else hi = Number(r.seq);
  }
  return lo;
}

async function readKind(k, sinceIso) {
  const from = await firstSeqSince(k.events, sinceIso);
  if (from == null) return { events: [], anchored: new Set() };
  const cols = `seq,${k.idCol},kind,at,${LOGGED_DIFF_FIELDS.map((f) => `p_${f}:${k.payloadCol}->${f}`).join(',')}`;
  const events = [];
  for (let s = from; ; s += 1000) {
    const rows = ok(await db.from(k.events).select(cols).gte('seq', s).lt('seq', s + 1000).order('seq'));
    for (const r of rows) {
      const payload = {};
      for (const f of LOGGED_DIFF_FIELDS) if (r[`p_${f}`] != null) payload[f] = r[`p_${f}`];
      events.push({ seq: Number(r.seq), id: r[k.idCol], kind: r.kind, at: r.at, payload });
    }
    if (!rows.length) {
      const more = ok(await db.from(k.events).select('seq').gte('seq', s).order('seq').limit(1));
      if (!more.length) break;
      s = Number(more[0].seq) - 1000;
    }
  }
  const ids = [...new Set(events.map((e) => e.id))];
  const anchored = new Set();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    for (const a of ok(await db.from(k.anchors).select(`${k.idCol},opened_seq`).in(k.idCol, part))) {
      if (Number(a.opened_seq) >= from) anchored.add(a[k.idCol]);
    }
  }
  return { events, anchored };
}

const nowMs = Date.now();
const sinceIso = new Date(nowMs - (HOURS + WARMUP) * 3_600_000).toISOString();
const measureFromMs = nowMs - HOURS * 3_600_000;
const perDay = (n) => Math.round((n * 24) / HOURS);
const out = {};
let bad = 0;
const DUMP = opt('--dump', null); // write the raw read (diff fields only) for offline analysis
const dump = {};
for (const k of KINDS) {
  const { events, anchored } = await readKind(k, sinceIso);
  if (DUMP) dump[k.kind] = { events, anchored: [...anchored] };
  const r = proveKind({ events, kind: k.kind, measureFromMs, anchoredIds: anchored });
  out[k.kind] = { ...r, readEvents: events.length };
  const fc = r.firstCounted;
  bad += fc.diffOldNew.length;
  console.log(`\n${k.kind}: ${events.length} events read (${r.scans} scans reconstructed), ${anchored.size} ids anchored in range`);
  for (const [name, c] of [['recorded', r.recorded], ['old replay', r.old], ['new replay', r.new]]) {
    console.log(`  ${name.padEnd(11)} ${String(c.total).padStart(6)} in ${HOURS} h = ${String(perDay(c.total)).padStart(6)}/day  (opened ${c.opened}, resized ${c.resized}, closed ${c.closed})`);
  }
  console.log(`  first counted moment, anchored ids: ${fc.ids} ids, ${fc.counted} counted · old = new: ${fc.sameOldNew}/${fc.ids}`
    + ` · recorded = old (reconstruction): ${fc.sameRecordedOld}/${fc.ids}`);
  for (const d of fc.diffOldNew.slice(0, 10)) console.log(`    DIFF old/new ${d.id}: old ${d.old} new ${d.new}`);
  for (const d of fc.diffRecordedOld.slice(0, 5)) console.log(`    note recorded/old ${d.id}: recorded ${d.recorded} old ${d.old}`);
}
if (DUMP) writeFileSync(DUMP, JSON.stringify({ measureFromMs, ...dump }));
const tot = (w) => perDay((out.edge?.[w]?.total ?? 0) + (out.calibration?.[w]?.total ?? 0));
console.log(`\nedge + calibration events/day: recorded ${tot('recorded')} · old replay ${tot('old')} · new replay ${tot('new')} (target ≤ 2,000)`);
console.log(bad ? `FAIL: ${bad} first counted moment(s) differ old vs new` : 'PASS: every anchored id has the same first counted moment (time + payload) old vs new');
if (JSON_OUT) {
  const slim = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { ...v, firstCounted: { ...v.firstCounted, diffRecordedOld: v.firstCounted.diffRecordedOld.slice(0, 50) } }]));
  writeFileSync(JSON_OUT, `${JSON.stringify({ target: banner, at: new Date(nowMs).toISOString(), hours: HOURS, warmup: WARMUP, ...slim }, null, 2)}\n`);
}
process.exit(bad ? 1 : 0);
