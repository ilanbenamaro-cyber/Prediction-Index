// test/edge-calibration-pages.test.js — PR 5.6 (plan 10.6; audit VX P1-5, P2-3, P1-1, CQ P2-5, BE P2-6), hermetically:
//   1. no LEDGER look left: no "LEDGER" in components/, no retired ed-/scr- classes anywhere in app/ or components/;
//   2. the primary Trade button is present on both pages and kind-correct (green edge, amber signal), and neutral when the
//      quote is stale, the edge untradable or closed, or no signal is on the list;
//   3. one EdgeDetail in two modes: full (page header, sticky action card, event log) and compact (the drawer);
//   4. the reliability diagram plots exactly the stored live bins (YES as stored, NO mirrored), and the page shows them;
//   5. the view models behind the ticket and the spell timeline (stored values only), and "older events omitted".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { reliabilityModel, ticketModel, timelineModel, calHero, calFocus, edgeHero, legRows } from '../lib/detail-view.mjs';
import { fmtRate, fmtShares } from '../lib/fmt.mjs';
import { canonicalJson } from '../core/edges/detect.js';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const GAL = 'app/(gallery)/dev/gallery';
const V = await import(`../${GAL}/_lib/views.tsx`);
const { EdgeDetail } = await import('../components/screener/EdgeDetail.tsx');
const { CalibrationPanel } = await import('../components/screener/CalibrationPanel.tsx');
const F = await import('./fixtures/gallery/index.mjs');

const NOW = Date.now();
const html = (el) => renderToStaticMarkup(el);
const edgeProps = (o = {}) => {
  const p = F.edgePageFixture(NOW);
  return { ...p, canonical: canonicalJson(p.edge.booksUsed), ...o };
};
/** The primary Trade link's opening tag. */
const primary = (h) => {
  const m = h.match(/<a [^>]*data-field="primary-trade"[^>]*>/);
  assert.ok(m, 'a primary Trade link is rendered');
  return m[0];
};

function files(dirs, re) {
  const out = [];
  const walk = (d) =>
    readdirSync(join(ROOT, d)).forEach((n) => {
      const p = join(d, n);
      if (statSync(join(ROOT, p)).isDirectory()) walk(p);
      else if (re.test(n)) out.push(p);
    });
  dirs.forEach(walk);
  return out;
}

// ── 1. no LEDGER ─────────────────────────────────────────────────────────────────────────────────────────────────
test('no LEDGER left: `grep -rn LEDGER components` is empty and the retired ed- / scr- classes are gone', () => {
  const ledger = files(['components'], /./).filter((f) => read(f).includes('LEDGER'));
  assert.deepEqual(ledger, []);
  const retired = /className=["{`][^"}`]*\b(?:ed|scr)-[a-z]|\.(?:ed|scr)-[a-z][\w-]*\s*[{,]/;
  const bad = files(['app', 'components'], /\.(?:tsx|ts|css)$/).filter((f) => retired.test(read(f)));
  assert.deepEqual(bad, []);
  assert.throws(() => read('components/screener/ScreenerStyles.tsx'), /ENOENT/);
});

// ── 2. the primary Trade button ──────────────────────────────────────────────────────────────────────────────────
test('edge page: a fresh tradable edge gets the guaranteed Trade button (green fill, "Trade the legs")', () => {
  const h = html(createElement(V.EdgeView));
  const a = primary(h);
  assert.match(a, /class="btn btn-g btn-block"/);
  assert.match(a, /data-quote="live"/);
  assert.match(h, /data-field="primary-trade"[^>]*>Trade the legs on Polymarket/);
  assert.doesNotMatch(h, /btn-s\b/, 'never the statistical colour on an edge');
});

test('calibration page: a fresh signal on the list gets the statistical Trade button (amber fill)', () => {
  const h = html(createElement(V.CalibrationView));
  const a = primary(h);
  assert.match(a, /class="btn btn-s btn-block"/);
  assert.match(a, /data-quote="live"/);
  assert.doesNotMatch(h, /btn-g\b/, 'never the guaranteed colour on a signal');
});

test('Trade button is neutral when the quote is stale, the edge untradable or closed, or no signal is listed', () => {
  const later = NOW + 10 * 60_000; // past the 3-minute staleness window
  const stale = primary(html(createElement(EdgeDetail, edgeProps({ nowMs: later }))));
  assert.match(stale, /class="btn btn-quiet btn-block"/);
  assert.match(stale, /data-quote="aged"/);
  const p = F.edgePageFixture(NOW);
  const untradable = html(createElement(EdgeDetail, edgeProps({ edge: { ...p.edge, tradable: false, reason: 'below_min_order' } })));
  assert.match(primary(untradable), /class="btn btn-quiet btn-block"/);
  assert.match(untradable, /data-field="primary-trade"[^>]*>View on Polymarket/);
  assert.match(primary(html(createElement(EdgeDetail, edgeProps({ current: false })))), /btn-quiet/);
  assert.match(primary(html(createElement(EdgeDetail, edgeProps({ absentScans: 1 })))), /btn-quiet/);
  for (const h of [stale, untradable]) assert.doesNotMatch(h, /btn-g\b/);

  const d = F.calibrationFixture(NOW);
  const calStale = html(createElement(CalibrationPanel, { d, nowMs: later, canonical: null }));
  assert.match(primary(calStale), /class="btn btn-quiet btn-block"/);
  const calNone = html(createElement(CalibrationPanel, { d: { ...d, current: [] }, nowMs: NOW, canonical: null }));
  assert.match(primary(calNone), /class="btn btn-quiet btn-block"/);
  assert.match(calNone, /Not on the calibration list/);
  const calMissing = html(
    createElement(CalibrationPanel, { d: { ...d, current: [{ ...d.current[0], tradable: false, missingAtLastScan: 1 }] }, nowMs: NOW, canonical: null }),
  );
  assert.match(primary(calMissing), /btn-quiet/);
  assert.doesNotMatch(calMissing, /tone-s/, 'a missing signal keeps its value neutral');
  for (const h of [calStale, calNone, calMissing]) assert.doesNotMatch(h, /btn-s\b/);
});

// ── 3. one EdgeDetail, two modes ─────────────────────────────────────────────────────────────────────────────────
test('EdgeDetail full vs compact: same pieces, the page chrome and the raw log only in full', () => {
  const full = html(createElement(EdgeDetail, edgeProps()));
  const compact = html(createElement(EdgeDetail, edgeProps({ compact: true })));
  assert.match(full, /data-field="edge-detail" data-mode="full"/);
  assert.match(compact, /data-field="edge-detail" data-mode="compact"/);
  for (const piece of ['hero-net', 'trade-ticket', 'leg-list', 'maths', 'depth-ladder', 'spell-timeline', 'books-proof', 'risk-note', 'primary-trade']) {
    assert.match(full, new RegExp(`data-field="${piece}"`), `full: ${piece}`);
    assert.match(compact, new RegExp(`data-field="${piece}"`), `compact: ${piece}`);
  }
  assert.match(full, /<h1 class="dp-title"/);
  assert.match(full, /class="card dp-action"/);
  assert.match(full, /data-field="history"/, 'full: the raw event log (collapsed)');
  assert.match(full, /<details class="dp-log">/);
  assert.doesNotMatch(compact, /<h1/, 'compact: no page title (the drawer has its own)');
  assert.doesNotMatch(compact, /data-field="history"/, 'compact: no raw log (Open full page)');
  assert.match(compact, /class="dp-action is-inline"/);
  // one depth ladder per leg
  const legs = F.edgePageFixture(NOW).edge.legs.length;
  assert.equal((full.match(/data-chart="depth-ladder"/g) ?? []).length, legs);
});

test('the drawer renders the same EdgeDetail in compact mode; Opportunities.tsx keeps no second edge rendering', () => {
  const h = html(createElement(V.OpportunitiesView, { variant: 'drawer' }));
  assert.match(h, /data-field="drawer"/);
  assert.match(h, /data-field="edge-detail" data-mode="compact"/);
  assert.match(primary(h), /class="btn btn-g btn-block"/);
  const src = read('components/opportunities/Opportunities.tsx');
  assert.match(src, /<EdgeDetail\s+compact/);
  assert.doesNotMatch(src, /mathsLine|RESOLUTION_RISK_NOTE|buyLines|feeModelLine/, 'the edge maths, ticket and risk come from EdgeDetail');
});

test('VX P2-3: no tamper control on the edge page or in either drawer; the demo lives on How it works', () => {
  for (const el of [
    createElement(V.EdgeView),
    createElement(V.CalibrationView),
    createElement(V.OpportunitiesView, { variant: 'drawer' }),
    createElement(V.OpportunitiesView, { variant: 'signal' }),
  ]) {
    const h = html(el);
    assert.doesNotMatch(h, /tamper/i);
    assert.match(h, /class="hashverify"/, 'the real check stays');
  }
  const how = html(createElement(V.HowItWorksView));
  assert.match(how, /<h3 id="verification" data-field="how-verification">How verification works<\/h3>/);
  assert.match(how, /<details class="how-demo">[\s\S]*data-field="tamper-demo"/, 'collapsed under How verification works');
  assert.match(how, /data-field="tamper-btn"/);
});

test('BE P2-6: a capped event log says "older events omitted" on the edge page and the calibration page', () => {
  assert.match(
    html(createElement(EdgeDetail, edgeProps({ olderOmitted: true }))),
    /data-field="older-omitted">Only the latest 200 events are shown; older events omitted\./,
  );
  assert.match(html(createElement(EdgeDetail, edgeProps({ olderOmitted: true, compact: true }))), /older events omitted/);
  assert.doesNotMatch(html(createElement(EdgeDetail, edgeProps())), /data-field="older-omitted"/);
  const d = F.calibrationFixture(NOW);
  assert.match(html(createElement(CalibrationPanel, { d: { ...d, olderOmitted: true }, nowMs: NOW })), /data-field="older-omitted"/);
});

// ── 4. the reliability diagram ───────────────────────────────────────────────────────────────────────────────────
const CURVE = [
  { band: 2, status: 'live', n: 1210, rate: 0.009, lo: 0.004, hi: 0.017, meanPrice: 0.0248 },
  { band: 3, status: 'collecting', n: 90, rate: null, lo: null, hi: null, meanPrice: null },
  { band: 5, status: 'live', n: 1840, rate: 0.03, lo: 0.02, hi: 0.04, meanPrice: 0.0868 },
  { band: 4, status: 'unconfirmed', n: 1620, rate: 0.05, lo: 0.04, hi: 0.06, meanPrice: 0.04 }, // not live: never plotted (D16)
];

test('reliability data equals the stored bin values: YES as stored, NO mirrored, only live bins, in price order', () => {
  const yes = reliabilityModel({ curve: CURVE, bands: F.CAL_BANDS, side: 'YES', ask: 0.092 });
  assert.deepEqual(yes.bins, [
    { label: '2–3%', price: 0.0248, rate: 0.009, lo: 0.004, hi: 0.017, n: 1210 },
    { label: '7.5–10%', price: 0.0868, rate: 0.03, lo: 0.02, hi: 0.04, n: 1840 },
  ]);
  assert.equal(yes.ask, 0.092);
  const no = reliabilityModel({ curve: CURVE, bands: F.CAL_BANDS, side: 'NO', ask: 0.913 });
  assert.deepEqual(no.bins, [
    { label: '90–92.5%', price: 1 - 0.0868, rate: 1 - 0.03, lo: 1 - 0.04, hi: 1 - 0.02, n: 1840 },
    { label: '97–98%', price: 1 - 0.0248, rate: 1 - 0.009, lo: 1 - 0.017, hi: 1 - 0.004, n: 1210 },
  ]);
  assert.equal(no.askLabel, 'You pay (NO)');
  assert.deepEqual(reliabilityModel({ curve: [], bands: null, side: 'YES', ask: null }).bins, []);
});

test('calibration page: the diagram is the hero, its data table is exactly the stored live bins, the ask is ringed', () => {
  const d = F.calibrationFixture(NOW);
  const h = html(createElement(V.CalibrationView));
  const hero = h.slice(h.indexOf('class="card card-s dp-hero"'), h.indexOf('class="card dp-action"'));
  assert.match(hero, /data-chart="reliability"/, 'inside the hero card');
  assert.match(hero, /data-field="reliability-ask"/);
  assert.match(hero, /data-field="bins-as-of">bins as of /);
  // the fixture's signal is the NO side: the hero sentence is in NO's view
  assert.match(hero, /Resolved NO <span class="num dp-cal-big">97\.0%<\/span>/);
  assert.match(hero, /you pay <span class="num dp-cal-big">91\.3%<\/span>/);
  const live = d.curve.filter((b) => b.status === 'live').sort((a, b) => b.meanPrice - a.meanPrice); // NO view: price order reverses
  const table = hero.slice(hero.indexOf('data-field="chart-data"'));
  const rows = [...table.matchAll(/<tr><th scope="row">([^<]*)<\/th>((?:<td[^>]*>[^<]*<\/td>)+)<\/tr>/g)].map((m) => [
    m[1],
    ...[...m[2].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((c) => c[1]),
  ]);
  assert.equal(rows.length, live.length, 'one row per live stored bin');
  live.forEach((b, i) => {
    assert.equal(rows[i][1], fmtRate(1 - b.meanPrice), `bin ${b.band}: priced`);
    assert.equal(rows[i][2], fmtRate(1 - b.rate), `bin ${b.band}: resolved`);
    assert.equal(rows[i][3], `${fmtRate(1 - b.hi)}–${fmtRate(1 - b.lo)}`, `bin ${b.band}: interval`);
    assert.equal(rows[i][4], String(b.n), `bin ${b.band}: n`);
  });
});

test('calFocus / calHero: the listed side wins; no live bin -> no rate sentence', () => {
  const d = F.calibrationFixture(NOW);
  assert.equal(calFocus(d).side, 'NO');
  assert.deepEqual({ side: calHero(d).side, resolved: calHero(d).resolved, pay: calHero(d).pay }, { side: 'NO', resolved: '97.0%', pay: '91.3%' });
  const off = { ...d, current: [], sides: d.sides.map((s) => ({ ...s, bin: { status: 'collecting', n: 40 } })) };
  assert.equal(calHero(off), null);
  const h = html(createElement(CalibrationPanel, { d: off, nowMs: NOW }));
  assert.match(h, /data-field="cal-hero-empty"/);
  assert.doesNotMatch(h, /data-field="cal-hero"/);
});

// ── 5. view models ───────────────────────────────────────────────────────────────────────────────────────────────
test('ticketModel: orders from the 4.2 buy lines, capital / lock-up / worst case from stored fields', () => {
  const { edge } = F.edgePageFixture(NOW);
  const t = ticketModel(edge);
  assert.equal(t.kind, 'guaranteed');
  assert.equal(t.orders.length, edge.legs.length);
  assert.match(t.orders[0], /^Buy [\d,.]+ (YES|NO) of .+ at ≤ 0\.\d{3}/);
  assert.match(t.fee, /^fee: worst case of two models/);
  assert.match(t.lockup, /^locked until ≥ /);
  assert.match(t.worst, /^\+\$[\d,.]+ net if every leg resolves as worded$/);
  // a row priced before the 4.2 rule: one order per leg at the stored size and the deepest walked ask
  const old = ticketModel({ ...edge, feeModel: undefined });
  assert.equal(
    old.orders[0],
    `Buy ${edge.shares.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${edge.legs[0].side} of ${edge.legs[0].question} at ≤ ${Math.max(...edge.booksUsed[0].map((l) => l.price)).toFixed(3)}`,
  );
  assert.equal(old.fee, null);
  assert.match(ticketModel({ ...edge, feeModel: undefined, reason: 'fee_unknown' }).fee, /fees unknown/);
  const sig = F.calibrationFixture(NOW).current[0];
  const s = ticketModel(sig);
  assert.equal(s.kind, 'statistical');
  assert.equal(s.orders.length, 1);
  assert.match(s.worst, /^−\$[\d,.]+ if it resolves YES$/);
  assert.match(s.lockup, /days to the end date$/);
});

test("timelineModel: logged spells oldest first with ISO instants, last net, and the open spell's close-grace gaps", () => {
  const { edge, events } = F.edgePageFixture(NOW);
  const tl = timelineModel(events, { nowMs: NOW, openGaps: 2 });
  assert.equal(Date.parse(tl.to), NOW);
  assert.equal(Date.parse(tl.to) - Date.parse(tl.from), 7 * 86_400_000);
  assert.equal(tl.spells.length, 3);
  assert.deepEqual(
    tl.spells.map((s) => s.closedAt == null),
    [false, false, true],
  );
  assert.equal(tl.spells[2].netPerShare, edge.netPerShare);
  assert.equal(tl.spells[2].gaps, 2);
  assert.equal(tl.spells[0].gaps, null, 'closed spells: gaps not recorded');
  assert.equal(tl.unplotted, 0);
  const h = html(createElement(EdgeDetail, edgeProps({ gaps: 2 })));
  assert.match(h, /class="ck-lbl"[^>]*>2 gaps</, 'the open spell is marked with its gap count');
});

test('edgeHero and legRows: stored values only', () => {
  const { edge } = F.edgePageFixture(NOW);
  const hero = edgeHero(edge);
  assert.match(hero.value, /^\+\$/);
  assert.equal(hero.note, 'locked in');
  assert.deepEqual(
    hero.stats.map((s) => s.key),
    ['per-share', 'size', 'days', 'annualized'],
  );
  assert.equal(edgeHero({ ...edge, reason: 'fee_unknown' }).note, 'before fees (fees unknown)');
  const rows = legRows(edge);
  assert.equal(rows.length, edge.legs.length);
  assert.ok(rows.every((r) => r.href?.startsWith('https://polymarket.com/event/')));
  assert.equal(legRows({ ...edge, legs: edge.legs.map((l) => ({ ...l, slug: undefined })) })[0].href, null);
});

test('Min order stays on the ticket: shown when stored, and it explains a below_min_order edge or signal', () => {
  const { edge } = F.edgePageFixture(NOW);
  assert.equal(ticketModel(edge).minOrder, null, 'unknown: no row, never "0 shares"');
  assert.equal(ticketModel(edge).untradable, null);
  const small = { ...edge, minOrderShares: 2500, tradable: false, reason: 'below_min_order' };
  const t = ticketModel(small);
  assert.equal(t.minOrder, '2,500 shares (the largest leg minimum)');
  assert.equal(t.untradable, `Untradable: ${fmtShares(edge.shares)} shares is below the 2,500-share minimum order`);
  assert.equal(ticketModel({ ...edge, minOrderShares: 5 }).untradable, null, 'a minimum alone is not a reason');
  assert.match(ticketModel({ ...edge, minOrderShares: null, reason: 'below_min_order' }).untradable, /below the order book’s minimum order$/);
  const sig = F.calibrationFixture(NOW).current[0];
  assert.equal(ticketModel(sig).minOrder, '5 shares');

  const h = html(createElement(EdgeDetail, edgeProps({ edge: small })));
  assert.match(h, /<dt>Min order<\/dt><dd class="num" data-field="ticket-min-order">2,500 shares \(the largest leg minimum\)<\/dd>/);
  const chip = h.match(/<span class="state-chip"[^>]*data-field="ticket-untradable"[^>]*>/);
  assert.ok(chip, 'the reason sits on a neutral StateChip');
  assert.doesNotMatch(chip[0], /tone-|btn-/);
  assert.match(h, /is below the 2,500-share minimum order/);
  assert.match(html(createElement(V.CalibrationView)), /data-field="ticket-min-order">5 shares</);
});
