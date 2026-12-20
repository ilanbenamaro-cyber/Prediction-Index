// test/close-grace-replay.test.js — the replay harness behind the R2 proof (lib/close-grace-replay.mjs): on a recorded
// log written by the OLD rules, the old replay reproduces it exactly, the new replay logs fewer events, and every
// id's first counted moment (time + payload) is identical across recorded / old / new.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proveKind, scanTimes, replay, presenceByScan } from '../lib/close-grace-replay.mjs';

const T0 = Date.parse('2026-12-16T00:00:00Z');
const at = (m) => new Date(T0 + m * 60_000).toISOString();
const p = (id, o = {}) => ({ id, shares: 100, netPerShare: 0.02, net: 2, tradable: true, ...o });

/** A recorded log as the OLD writer would have written it (close on the first miss, reopen = opened). */
function recorded() {
  const ev = [];
  let seq = 0;
  const add = (m, id, kind, payload) => ev.push({ seq: ++seq, id, kind, at: at(m), payload });
  // A: counted from the start, flickers: absent 1 scan every 3 minutes (old: closed + opened each time)
  add(0, 'A', 'opened', p('A'));
  for (let m = 3; m < 30; m += 3) {
    add(m, 'A', 'closed', p('A'));
    add(m + 1, 'A', 'opened', p('A'));
  }
  // B: opens uncounted, gone 2 scans, back counted (old: opened(counted) = first counted moment at minute 8)
  add(5, 'B', 'opened', p('B', { tradable: false }));
  add(6, 'B', 'closed', p('B', { tradable: false }));
  add(8, 'B', 'opened', p('B'));
  // C: real close (gone 6 scans), back uncounted, later counted via a forced resize
  add(10, 'C', 'opened', p('C', { tradable: false }));
  add(12, 'C', 'closed', p('C', { tradable: false }));
  add(18, 'C', 'opened', p('C', { tradable: false }));
  add(25, 'C', 'resized', p('C'));
  // D: a size drift logged as resizes (≥ 25 % moves), always present
  add(1, 'D', 'opened', p('D', { shares: 100 }));
  add(7, 'D', 'resized', p('D', { shares: 70 }));
  add(14, 'D', 'resized', p('D', { shares: 50 }));
  // a heartbeat: something happens every minute up to 31 so every scan has a time
  for (let m = 0; m <= 31; m++) add(m, `hb${m}`, 'opened', p(`hb${m}`, { tradable: false }));
  return ev.sort((x, y) => Date.parse(x.at) - Date.parse(y.at) || x.seq - y.seq).map((e, i) => ({ ...e, seq: i + 1 }));
}

test('scanTimes fills one synthetic scan per missing minute', () => {
  const t = scanTimes([{ at: at(0) }, { at: at(3) }, { at: at(3) }, { at: at(4) }]);
  assert.deepEqual(
    t.map((x) => (x - T0) / 60_000),
    [0, 1, 2, 3, 4],
  );
});

test('old replay reproduces the recorded log; the new replay logs fewer events; first counted moments identical', () => {
  const ev = recorded();
  const r = proveKind({ events: ev, kind: 'edge' });
  assert.deepEqual(r.old, r.recorded, 'reconstruction + old rules = the recorded log');
  assert.ok(r.new.total < r.old.total, JSON.stringify(r));
  assert.equal(r.firstCounted.diffOldNew.length, 0, JSON.stringify(r.firstCounted.diffOldNew));
  assert.equal(r.firstCounted.diffRecordedOld.length, 0, JSON.stringify(r.firstCounted.diffRecordedOld));
  assert.ok(r.firstCounted.counted >= 4);
  // A logs once (no flicker closes inside the grace); B's first counted moment is minute 8 in both (opened vs resized)
  const newEv = replay(presenceByScan(ev, scanTimes(ev)), { kind: 'edge', grace: 2, resizeFrac: 0.25 });
  assert.deepEqual(
    newEv.filter((e) => e.id === 'A').map((e) => e.kind),
    ['opened'],
  );
  assert.deepEqual(
    newEv.filter((e) => e.id === 'B').map((e) => [e.kind, e.at]),
    [
      ['opened', at(5)],
      ['resized', at(8)],
    ],
  );
  assert.deepEqual(
    newEv.filter((e) => e.id === 'C').map((e) => e.kind),
    ['opened', 'closed', 'opened', 'resized'],
  );
});

test('calibration replay: 50% resize threshold drops the 30% move, first counted unchanged', () => {
  const ev = recorded().map((e) => ({ ...e, payload: { ...e.payload, kind: 'calibration', evPerShare: 0.02, binsVersion: 'v1', binKey: 'k' } }));
  const r = proveKind({ events: ev, kind: 'calibration' });
  assert.deepEqual(r.old, r.recorded);
  assert.ok(r.new.total < r.old.total, JSON.stringify(r));
  assert.equal(r.firstCounted.diffOldNew.length, 0);
  // D (100 -> 70 -> 50 shares): 25 % logs both moves, 50 % only the cumulative −50 %
  const { presenceByScan: pbs, scanTimes: st } = { presenceByScan, scanTimes };
  const scans = pbs(ev, st(ev));
  const dOf = (frac) =>
    replay(scans, { kind: 'calibration', grace: 2, resizeFrac: frac })
      .filter((e) => e.id === 'D' && e.kind === 'resized')
      .map((e) => e.at);
  assert.deepEqual(dOf(0.25), [at(7), at(14)]);
  assert.deepEqual(dOf(0.5), [at(14)]);
});
