// lib/close-grace-replay.mjs — pure replay of a RECORDED event log through the old and the new scan diff (plan R2 proof,
// PR 2.1). No I/O. scripts/dry/close-grace-replay.mjs feeds it prod events read-only.
//
// Reconstruction: the log only shows changes, so each id's per-scan state is rebuilt from it: present from an
// opened/resized event (with that event's payload) until a closed event. Scan instants are the distinct event times
// plus one synthetic scan per further minute between them (the scan cron runs every minute; scans that changed nothing
// left no event). Sub-threshold moves were never logged, so a present id keeps its last logged payload between events.
// The reconstruction is replayed through
//   old = diffEdges grace 0, resize 25% (edges and calibration; diffCalibration's bins-version forced resize), and
//   new = grace CLOSE_GRACE, resize 25% edges / 50% calibration, resize cooldown (default RESIZE_COOLDOWN_MS),
// each with its own current-table state (logged baseline, absent_scans). Outputs: event counts per kind, and per id
// the first counted moment (core/record/score.js qualifyingEvent over that replay's events: scan time + payload).
import { diffEdges, RESIZE_FRAC, CAL_RESIZE_FRAC, CLOSE_GRACE, RESIZE_COOLDOWN_MS } from './edges-diff.mjs';
import { diffCalibration } from './scan-run.mjs';
import { qualifyingEvent } from '../core/record/score.js';

const MIN = 60_000;

/** Distinct event times + synthetic minute scans in between (a gap of g ms holds round(g / 1 min) − 1 extra scans). */
export function scanTimes(events) {
  const ts = [...new Set(events.map((e) => Date.parse(e.at)))].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < ts.length; i++) {
    out.push(ts[i]);
    const gap = i + 1 < ts.length ? ts[i + 1] - ts[i] : 0;
    const extra = Math.max(0, Math.round(gap / MIN) - 1);
    for (let k = 1; k <= extra; k++) out.push(ts[i] + (k * gap) / (extra + 1));
  }
  return out;
}

/**
 * Per-scan presence from the recorded log: { initial, scans: [time, Map<id, payload>][] }. `initial` = ids present
 * before the first event (their first in-range event is not an opened): present from the start with that payload.
 * @param {{seq:number, id:string, kind:string, at:string, payload:object}[]} events seq order
 */
export function presenceByScan(events, times) {
  const byTime = new Map();
  for (const e of events) {
    const t = Date.parse(e.at);
    if (!byTime.has(t)) byTime.set(t, []);
    byTime.get(t).push(e);
  }
  const state = new Map();
  const seen = new Set();
  for (const e of events) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    if (e.kind !== 'opened') state.set(e.id, e.payload); // pre-existing at the start
  }
  const initial = new Map(state);
  const out = [];
  for (const t of times) {
    for (const e of byTime.get(t) ?? []) {
      if (e.kind === 'closed') state.delete(e.id);
      else state.set(e.id, e.payload);
    }
    out.push([t, new Map(state)]);
  }
  return { initial, scans: out };
}

/** Replay scans through one diff configuration. kind 'edge' | 'calibration'. */
export function replay({ initial, scans }, { kind, grace, resizeFrac, cooldownMs = 0 }) {
  const cur = new Map(); // id -> { logged, absentScans }
  const events = [];
  let seq = 0;
  for (const [id, p] of initial) cur.set(id, { logged: p, absentScans: 0 }); // pre-existing ids start current, unlogged
  const diffFn = (prev, next) => diffEdges(prev, next, { grace, resizeFrac, cooldownMs });
  for (const [t, present] of scans) {
    const prev = new Map(cur);
    // each scan's state carries that scan's computedAt (the resize cooldown measures scan-to-scan with it)
    const at0 = new Date(t).toISOString();
    const next = new Map([...present].map(([id, p]) => [id, { ...p, computedAt: at0 }]));
    const diff = kind === 'calibration' ? diffCalibration(prev, next, {}, diffFn).diff : diffFn(prev, next);
    const at = new Date(t).toISOString();
    for (const e of diff.opened) {
      events.push({ seq: ++seq, id: e.id, kind: 'opened', at, payload: e });
    }
    for (const e of diff.resized) {
      events.push({ seq: ++seq, id: e.id, kind: 'resized', at, payload: e });
    }
    for (const e of diff.closed) {
      events.push({ seq: ++seq, id: e.id, kind: 'closed', at, payload: e });
    }
    const relog = new Map([...diff.opened, ...diff.resized].map((e) => [e.id, e]));
    for (const [id, n] of next) cur.set(id, { logged: relog.get(id) ?? cur.get(id)?.logged ?? n, absentScans: 0 });
    for (const [id, n] of diff.absent) cur.set(id, { ...cur.get(id), absentScans: n });
    for (const e of diff.closed) cur.delete(e.id);
  }
  return events;
}

const countKinds = (evs, fromMs = -Infinity) => {
  const c = { opened: 0, resized: 0, closed: 0, total: 0 };
  for (const e of evs)
    if (Date.parse(e.at) >= fromMs) {
      c[e.kind]++;
      c.total++;
    }
  return c;
};

/** First counted moment per id (qualifyingEvent: first opened/resized with a counted payload). */
export function firstCounted(evs) {
  const by = new Map();
  for (const e of evs) {
    if (!by.has(e.id)) by.set(e.id, []);
    by.get(e.id).push(e);
  }
  const out = new Map();
  for (const [id, list] of by) {
    const q = qualifyingEvent(list.map((e) => ({ seq: e.seq, kind: e.kind, payload: e.payload })));
    const ev = q ? list.find((e) => e.seq === q.seq) : null;
    out.set(id, ev ? { at: ev.at, payload: ev.payload } : null);
  }
  return out;
}

// times compare as instants (PostgREST returns "+00:00", the replay writes "Z"); payloads without computedAt (the
// replay stamps the scan time on it, the recorded log carries the detection time)
const strip = ({ computedAt, ...rest }) => {
  void computedAt;
  return rest;
};
const same = (a, b) =>
  (a === null && b === null) || (!!a && !!b && Date.parse(a.at) === Date.parse(b.at) && JSON.stringify(strip(a.payload)) === JSON.stringify(strip(b.payload)));

/**
 * The whole proof for one kind. `events` = recorded log (seq order, payloads = the diff fields), `measureFromMs` =
 * start of the measured window (earlier events are warm-up), `anchoredIds` = ids whose FIRST EVER opened is in range
 * (their whole history is in `events`, so their first counted moment is fully determined).
 */
export function proveKind({ events, kind, measureFromMs = -Infinity, anchoredIds = null, cooldownMs = RESIZE_COOLDOWN_MS }) {
  const times = scanTimes(events);
  const scans = presenceByScan(events, times);
  const oldEv = replay(scans, { kind, grace: 0, resizeFrac: RESIZE_FRAC });
  const newEv = replay(scans, { kind, grace: CLOSE_GRACE, resizeFrac: kind === 'calibration' ? CAL_RESIZE_FRAC : RESIZE_FRAC, cooldownMs });
  const fOld = firstCounted(oldEv),
    fNew = firstCounted(newEv),
    fRec = firstCounted(events);
  const ids = anchoredIds ? [...anchoredIds] : [...new Set(events.map((e) => e.id))];
  const cmp = { ids: ids.length, counted: 0, sameOldNew: 0, diffOldNew: [], sameRecordedOld: 0, diffRecordedOld: [] };
  for (const id of ids) {
    const o = fOld.get(id) ?? null,
      n = fNew.get(id) ?? null,
      r = fRec.get(id) ?? null;
    if (o) cmp.counted++;
    if (same(o, n)) cmp.sameOldNew++;
    else cmp.diffOldNew.push({ id, old: o?.at ?? null, new: n?.at ?? null });
    if (same(r, o)) cmp.sameRecordedOld++;
    else cmp.diffRecordedOld.push({ id, recorded: r?.at ?? null, old: o?.at ?? null });
  }
  return {
    kind,
    scans: times.length,
    cooldownMs,
    recorded: countKinds(events, measureFromMs),
    old: countKinds(oldEv, measureFromMs),
    new: countKinds(newEv, measureFromMs),
    firstCounted: cmp,
  };
}
