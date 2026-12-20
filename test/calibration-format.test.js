// test/calibration-format.test.js — calibration panel view models (lib/calibration-format.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as calFormat from '../lib/calibration-format.mjs';

const { panelModel, sideView, LABEL } = calFormat;

test('the label is exact', () => {
  assert.equal(LABEL, 'statistical, not guaranteed');
});

test('NO side shows the mirrored rate and interval', () => {
  const v = sideView({ n: 400, rate: 0.95, lo: 0.924, hi: 0.967 }, 'NO');
  assert.ok(Math.abs(v.rate - 0.05) < 1e-12);
  assert.ok(Math.abs(v.lo - 0.033) < 1e-12 && Math.abs(v.hi - 0.076) < 1e-12);
  assert.deepEqual(sideView({ rate: null }, 'YES'), { rate: null, lo: null, hi: null });
});

test('panel: collecting/unconfirmed show status and n only; live places the ask', () => {
  assert.deepEqual(panelModel({ bin: { status: 'collecting', n: 120 }, side: 'YES', ask: 0.5 }),
    { status: 'collecting', n: 120, rate: null, lo: null, hi: null, ask: 0.5, label: LABEL });
  assert.equal(panelModel({ bin: { status: 'unconfirmed', n: 900, rate: 0.5 }, side: 'YES', ask: 0.5 }).rate, null);
  const live = panelModel({ bin: { status: 'live', n: 400, rate: 0.95, lo: 0.924, hi: 0.967, direction: 'over' }, side: 'YES', ask: 0.9 });
  assert.equal(live.position, 'below_interval');
  assert.equal(panelModel({ bin: null, side: 'YES', ask: null }).status, 'no_bin');
});

test('CQ P2-4: the dead v1 screener helpers stay deleted', () => {
  for (const name of ['toCalRow', 'filterCalRows', 'sortCalRows', 'eventCounts', 'buildCalRows', 'calHeader', 'parseCalParams', 'calFeeLines']) {
    assert.equal(name in calFormat, false, `${name} is back in lib/calibration-format.mjs`);
  }
});
