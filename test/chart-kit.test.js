// test/chart-kit.test.js — the chart kit (components/charts, PR 5.2), hermetically:
//   1. pure core: the summary sentences, label thinning and ticks, the collecting threshold, the stepper reducer;
//   2. rendered (react-dom/server on the gallery fixtures): every drawn chart has one role="img" named by a summary,
//      a data table whose rows are exactly the plotted points, no SVG text, and nothing below the collecting
//      threshold draws a mark;
//   3. colour: no kind colour (--g / --s / --neg and their aliases) in chart markup or in the kit's CSS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const kit = await import('../components/charts/kit.ts');
const S = await import('../components/charts/summary.ts');
const step = await import('../components/charts/stepper.ts');
const { ChartsView } = await import('../app/(gallery)/dev/gallery/_lib/charts-view.tsx');
const V = await import('../app/(gallery)/dev/gallery/_lib/views.tsx');
const { PriceHistoryChart } = await import('../components/charts/PriceHistoryChart.tsx');
const { Sparkline } = await import('../components/charts/Sparkline.tsx');
const { TimingCurveChart } = await import('../components/charts/TimingCurveChart.tsx');
const F = await import('./fixtures/gallery/charts.mjs');
const { fmtPct } = await import('../lib/fmt.mjs');

const render = (el) => renderToStaticMarkup(el);

// ── 1. pure core ────────────────────────────────────────────────────────────
test('summary: the plan example, word for word', () => {
  const pts = [
    { date: '2026-11-17', value: 0.48 },
    { date: '2026-11-30', value: 0.41 },
    { date: '2026-12-10', value: 0.66 },
    { date: '2026-12-19', value: 0.62 },
  ];
  assert.equal(
    S.seriesSummary('YES', pts, (v) => fmtPct(v), '2026-12-19'),
    'YES 62% today, from 48% on Nov 17; low 41%, high 66%.',
  );
  assert.equal(
    S.seriesSummary('YES', pts, (v) => fmtPct(v)),
    'YES 62% on Dec 19, from 48% on Nov 17; low 41%, high 66%.',
  );
  assert.equal(
    S.seriesSummary('YES', pts.slice(0, 1), (v) => fmtPct(v)),
    'YES 48% on Nov 17.',
  );
  assert.equal(
    S.seriesSummary('YES', [], (v) => fmtPct(v)),
    '',
  );
});

test('summary: curves, ranks and sentence joining', () => {
  assert.equal(
    S.curveSummary(
      'Chance above',
      [
        { x: '$1.8T', y: '90%' },
        { x: '$5T', y: '3%' },
      ],
      'falling to',
      ['median $2.4T'],
    ),
    'Chance above: 90% at $1.8T, falling to 3% at $5T; median $2.4T.',
  );
  assert.equal(
    S.rankSummary(
      [
        { label: 'A', value: '41%' },
        { label: 'B', value: '22%' },
        { label: 'C', value: '12%' },
      ],
      'outcome',
      14,
    ),
    'Leading: A 41%, then B 22% and C 12%; 14 outcomes in all.',
  );
  assert.equal(S.rankSummary([{ label: 'A', value: '100%' }], 'outcome'), 'Leading: A 100%; 1 outcome in all.');
  assert.equal(S.sentence(['a', null, '', false, 'b;']), 'a; b.');
});

test('thinning: horizontal labels keep every k-th label so none overlap; all fit when there is room', () => {
  const labels = Array.from({ length: 12 }, (_, i) => ({ f: i / 11, text: `Dec ${10 + i}` }));
  assert.deepEqual(
    kit.thinLabels(labels, 2000),
    labels.map((_, i) => i),
    'wide: every label',
  );
  const narrow = kit.thinLabels(labels, 280);
  assert.ok(narrow.length < labels.length && narrow.length >= 2, `narrow keeps some: ${narrow}`);
  assert.equal(narrow[0], 0, 'starts at the first label');
  const k = narrow[1] - narrow[0];
  narrow.forEach((v, i) => assert.equal(v, i * k, 'evenly stepped'));
  for (let j = 1; j < narrow.length; j++) {
    const a = labels[narrow[j - 1]];
    const b = labels[narrow[j]];
    assert.ok(kit.labelLeft(b, 280) >= kit.labelLeft(a, 280) + kit.labelWidth(a.text) + kit.LABEL_GAP_PX, `no overlap ${j}`);
  }
  // the smallest step that works: one step less would overlap
  if (k > 1) {
    const idx = labels.map((_, i) => i).filter((i) => i % (k - 1) === 0);
    const clash = idx.some(
      (v, j) => j > 0 && kit.labelLeft(labels[v], 280) < kit.labelLeft(labels[idx[j - 1]], 280) + kit.labelWidth(labels[idx[j - 1]].text) + kit.LABEL_GAP_PX,
    );
    assert.ok(clash, 'k is minimal');
  }
  assert.deepEqual(kit.thinLabels([], 300), []);
  assert.deepEqual(kit.thinLabels([{ f: 0.5, text: 'x'.repeat(80) }], 100), [0], 'one label always shows');
  // edge labels are clamped inside the plot and anchored to the edge
  assert.equal(kit.labelLeft({ f: 0, text: 'Nov 17' }, 300), 0);
  assert.equal(kit.labelAnchor({ f: 0, text: 'Nov 17' }, 300), 'start');
  assert.equal(kit.labelAnchor({ f: 1, text: 'Nov 17' }, 300), 'end');
  assert.equal(kit.labelAnchor({ f: 0.5, text: 'Nov 17' }, 300), 'middle');
  assert.ok(kit.labelLeft({ f: 1, text: 'Nov 17' }, 300) + kit.labelWidth('Nov 17') <= 300);
  // at the 11px floor the estimate never undercounts IBM Plex Mono (0.6em = 6.6px per character)
  assert.ok(kit.CHAR_PX >= 6.6);
});

test('ticks: round linear ticks inside the domain; day ticks on whole days only', () => {
  assert.deepEqual(kit.linearTicks(0, 1, 5), [0, 0.2, 0.4, 0.6, 0.8, 1]);
  assert.deepEqual(kit.linearTicks(2, 2), [2]);
  const lo = Date.parse('2026-12-15T00:00:00Z');
  const hi = Date.parse('2026-12-17T00:00:00Z');
  const t = kit.dayTicks(lo, hi, 8);
  assert.ok(t.length >= 2 && t.every((x) => x % 86_400_000 === 0), 'whole days, never 6-hourly repeats');
  assert.equal(new Set(t.map((x) => kit.isoDay(x))).size, t.length, 'no day printed twice');
  assert.equal(kit.tickDigits([0.9, 0.95, 1], 100), 0);
  assert.equal(kit.tickDigits([0.99, 0.995, 1], 100), 1);
  assert.equal(kit.gutter(['100%']) >= 28, true);
});

test('collecting threshold: below the minimum is { status: "collecting" }, never a line (D16)', () => {
  assert.deepEqual(kit.collecting(0), { status: 'collecting', have: 0, need: 2 });
  assert.deepEqual(kit.collecting(1), { status: 'collecting', have: 1, need: 2 });
  assert.deepEqual(kit.collecting(2), { status: 'ok' });
  assert.deepEqual(kit.collecting(0, 1), { status: 'collecting', have: 0, need: 1 });
  assert.equal(kit.MIN_POINTS, 2);
  assert.equal(kit.linePath([[0, 0]]), '', 'one point draws no line');
  // a one-day history renders the collecting copy and no mark
  const one = render(createElement(PriceHistoryChart, F.collectingHistory));
  assert.match(one, /data-status="collecting"/);
  assert.match(one, /Collecting history/);
  assert.doesNotMatch(one, /<svg|class="ck-line|role="img"/);
  const spark = render(createElement(Sparkline, { ...F.sparkCollecting }));
  assert.match(spark, /data-status="collecting"/);
  assert.doesNotMatch(spark, /<svg/);
  const unproven = render(createElement(TimingCurveChart, F.timingUnproven));
  assert.match(unproven, /No timing curve/);
  assert.doesNotMatch(unproven, /<svg/);
  // two days: a line
  const two = render(createElement(PriceHistoryChart, { ...F.binaryHistory, points: F.binaryHistory.points.slice(-2) }));
  assert.match(two, /class="ck-line"/);
});

test('stepper reducer: arrows step and stop at the ends, Home/End jump, Escape clears; pointer picks the nearest', () => {
  const s0 = { i: null, n: 4 };
  const r = step.stepReducer;
  assert.equal(r(s0, { type: 'next' }).i, 0, '→ from nothing starts at the first point');
  assert.equal(r(s0, { type: 'prev' }).i, 3, '← from nothing starts at the newest');
  assert.equal(r({ i: 3, n: 4 }, { type: 'next' }).i, 3, 'no wrap at the end');
  assert.equal(r({ i: 0, n: 4 }, { type: 'prev' }).i, 0, 'no wrap at the start');
  assert.equal(r({ i: 1, n: 4 }, { type: 'next' }).i, 2);
  assert.equal(r({ i: 1, n: 4 }, { type: 'last' }).i, 3);
  assert.equal(r({ i: 2, n: 4 }, { type: 'first' }).i, 0);
  assert.equal(r({ i: 2, n: 4 }, { type: 'clear' }).i, null);
  assert.equal(r(s0, { type: 'set', i: 9 }).i, 3, 'set clamps');
  assert.equal(r(s0, { type: 'set', i: 1.4 }).i, 1);
  assert.deepEqual(r({ i: null, n: 0 }, { type: 'next' }), { i: null, n: 0 }, 'no points: nothing to select');
  assert.deepEqual(step.keyAction('ArrowRight'), { type: 'next' });
  assert.deepEqual(step.keyAction('ArrowDown'), { type: 'next' });
  assert.deepEqual(step.keyAction('ArrowLeft'), { type: 'prev' });
  assert.deepEqual(step.keyAction('ArrowUp'), { type: 'prev' });
  assert.deepEqual(step.keyAction('Home'), { type: 'first' });
  assert.deepEqual(step.keyAction('End'), { type: 'last' });
  assert.deepEqual(step.keyAction('Escape'), { type: 'clear' });
  assert.equal(step.keyAction('Tab'), null, 'Tab still leaves the chart');
  assert.equal(step.nearestIndex([0, 0.25, 0.5, 1], 0.6), 2);
  assert.equal(step.nearestIndex([], 0.6), -1);
  assert.equal(step.readout(['Dec 17: YES 62%', 'Dec 18: YES 63%'], 1), 'Dec 18: YES 63% (2 of 2)');
  assert.equal(step.readout(['a'], null), '');
});

// ── 2. rendered ─────────────────────────────────────────────────────────────
const CHARTS = render(createElement(ChartsView));
const MARKET_PAGES = ['survival', 'bucket', 'touch', 'categorical', 'binary', 'deadline-cdf'].map((s) => render(createElement(V.MarketView, { shape: s })));
const WATCH = render(createElement(V.WatchlistView));

/** Each kit <figure> in some markup: its attributes and inner HTML. */
function figures(html) {
  const out = [];
  const re = /<figure class="ck"([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const end = html.indexOf('</figure>', m.index);
    out.push({ attrs: m[1], body: html.slice(m.index, end) });
  }
  return out;
}

test('every drawn chart: one role="img" named by a summary, a stepper, a "Show data" table with one row per plotted point', () => {
  let drawn = 0;
  const kinds = new Set();
  for (const html of [CHARTS, ...MARKET_PAGES, WATCH]) {
    for (const f of figures(html)) {
      if (!/data-status="ok"/.test(f.attrs)) continue;
      drawn += 1;
      kinds.add(/data-chart="([^"]+)"/.exec(f.attrs)[1]);
      const imgs = f.body.match(/role="img"/g) ?? [];
      assert.equal(imgs.length, 1, `one image: ${f.attrs}`);
      const label = /role="img" aria-label="([^"]*)"/.exec(f.body)?.[1] ?? '';
      assert.ok(label.length > 20 && label.endsWith('.') && !/\.;|;;|\.\./.test(label), `a summary sentence: "${label}"`);
      assert.match(f.body, /data-field="chart-stepper"[^>]*tabindex="0"|tabindex="0"[^>]*data-field="chart-stepper"/, 'a focusable stepper');
      assert.match(f.body, /aria-live="polite"/, 'a live readout');
      assert.match(f.body, /<summary>Show data<\/summary>/);
      const plotted = Number(/data-plotted="(\d+)"/.exec(f.attrs)[1]);
      const tbody = f.body.slice(f.body.indexOf('<tbody>'), f.body.indexOf('</tbody>'));
      const rows = (tbody.match(/<tr>/g) ?? []).length;
      assert.ok(plotted > 0, 'plots something');
      assert.equal(rows, plotted, `table rows = plotted points (${f.attrs})`);
      // where a path records its vertex count, the primary series has one vertex per plotted point
      const n = /class="ck-(?:line|dots)"[^>]*data-n="(\d+)"|data-n="(\d+)"[^>]*class="ck-line"/.exec(f.body);
      if (n && /data-chart="(distribution-cdf|timing-curve|depth-ladder|reliability)"/.test(f.attrs))
        assert.equal(Number(n[1] ?? n[2]), plotted, `vertices = rows (${f.attrs})`);
      assert.doesNotMatch(f.body, /<text[\s>]/, 'no SVG text: labels are HTML at the type scale');
    }
  }
  for (const k of [
    'price-history',
    'distribution-cdf',
    'distribution-density',
    'timing-curve',
    'touch-ladder',
    'categorical-bars',
    'depth-ladder',
    'spell-timeline',
    'reliability',
    'record-bars',
  ]) {
    assert.ok(kinds.has(k), `drawn somewhere: ${k}`);
  }
  assert.ok(drawn >= 25, `drawn ${drawn}`);
});

test('the bars and steps drawn equal the rows: categorical bars, density buckets, record months, spells, windows', () => {
  for (const f of figures(CHARTS).filter((x) => /data-status="ok"/.test(x.attrs))) {
    const kind = /data-chart="([^"]+)"/.exec(f.attrs)[1];
    const plotted = Number(/data-plotted="(\d+)"/.exec(f.attrs)[1]);
    const count = (re) => (f.body.match(re) ?? []).length;
    if (kind === 'categorical-bars') assert.equal(count(/class="ck-bar" data-s/g), plotted, 'one bar per outcome (incl. "more")');
    if (kind === 'distribution-density') assert.equal(count(/<rect class="ck-fill/g), plotted);
    if (kind === 'record-bars') assert.equal(count(/<rect class="ck-fill/g), plotted * 2, 'hit + rest per month');
    if (kind === 'spell-timeline') assert.equal(count(/<rect class="ck-fill/g), plotted);
  }
});

test('sparkline: a summary name, the line, and a data table row per point', () => {
  const html = render(createElement(Sparkline, { ...F.sparkNet, showData: true }));
  assert.match(html, /role="img" aria-label="Net per share [^"]+, from [^"]+; low [^"]+, high [^"]+\."/);
  assert.equal((html.match(/<tbody>.*<\/tbody>/s)[0].match(/<tr>/g) ?? []).length, F.sparkNet.points.length);
  assert.match(html, /data-plotted="14"/);
});

// ── 3. colour ───────────────────────────────────────────────────────────────
const KIND = /var\(--(?:g|s|neg|g-ink|s-ink|g-wash|s-wash|neg-wash|accent-amber|accent-green|accent-red|c-high|c-med|c-low|tier1)\)|tone-[gsr]\b|is-[gs]\b/;

test('no kind colour in chart output (render + grep) or in the kit CSS', () => {
  for (const html of [CHARTS, ...MARKET_PAGES, WATCH]) {
    for (const f of figures(html)) assert.doesNotMatch(f.body, KIND, `kind colour in ${f.attrs}`);
  }
  assert.doesNotMatch(CHARTS.replace(/<header[\s\S]*?<\/header>/g, ''), /var\(--(?:g|s|neg)\)/);
  const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  const kitCss = css.slice(css.indexOf('/* ── chart kit (PR 5.2'));
  assert.ok(kitCss.length > 2000, 'found the kit block');
  assert.doesNotMatch(kitCss, KIND, 'kit CSS uses chart and text tokens only');
  // every colour the kit's marks take comes from the chart tokens (or a text/surface token for rings and labels)
  const vars = new Set([...kitCss.matchAll(/var\(--([a-z0-9-]+)\)/g)].map((m) => m[1]));
  const allowed =
    /^(f|ch-1|ch-2|ch-3|ch-ref|ch-band|ck-c|ck-h|ck-l|ck-r|text|text-2|text-3|info|focus|border|border-strong|surface-1|surface-3|font-mono|font-sans|fs-11|fs-12|sp-\d+|radius-sm|lh-data|target-min|target-gap)$/;
  for (const v of vars) assert.match(v, allowed, `kit CSS token --${v}`);
  // the seven SVG font-size exceptions are gone (the kit measures; labels are HTML at token sizes)
  const allow = JSON.parse(readFileSync(new URL('./design-tokens-allow.json', import.meta.url), 'utf8'));
  assert.deepEqual(allow.entries, []);
});

test('client islands stay free of d3 (it runs on the server only)', () => {
  for (const f of ['ChartFrame.tsx', 'ChartStepper.tsx', 'axis.ts', 'stepper.ts']) {
    const src = readFileSync(new URL(`../components/charts/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /from 'd3-|from '\.\/kit'/, f);
  }
  for (const f of ['ChartFrame.tsx', 'ChartStepper.tsx']) {
    assert.match(readFileSync(new URL(`../components/charts/${f}`, import.meta.url), 'utf8'), /^'use client';/, f);
  }
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const d of ['d3-scale', 'd3-shape', 'd3-array']) assert.match(pkg.dependencies[d], /^\d+\.\d+\.\d+$/, `${d} pinned exactly`);
});
