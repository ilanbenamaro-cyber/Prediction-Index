// PR 3.2 (CQ P2-3; VX P2-5, P2-6, P2-10): lib/fmt.mjs is THE display formatter. Snapshot-style tables pin every
// edge case; the grep test keeps local formatter copies out of components/ and app/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DASH,
  fmtNum,
  fmtUsd,
  fmtUsdCompact,
  fmtPct,
  fmtRate,
  fmtPp,
  fmtCents,
  fmtShares,
  fmtDec,
  fmtUnit,
  fmtDateTime,
  fmtRelative,
  fmtDay,
  fmtDayShort,
  fmtAge,
  fmtDays,
  fmtMinutes,
} from '../lib/fmt.mjs';

const MISSING = [null, undefined, NaN, Infinity, -Infinity, '', 'abc'];
const table = (fn, rows) => rows.map(([input, opts]) => [input, opts ?? null, fn(input, opts)]);

test('missing input → "—" for every number formatter', () => {
  for (const f of [fmtNum, fmtUsd, fmtUsdCompact, fmtPct, fmtPp, fmtCents, fmtShares, fmtDec]) {
    for (const v of MISSING) assert.equal(f(v), DASH, `${f.name}(${String(v)})`);
  }
  for (const v of MISSING) assert.equal(fmtUnit(v, 'T'), DASH);
  for (const v of [null, undefined, 'nope', NaN]) assert.equal(fmtDateTime(v), DASH);
});

test('fmtNum snapshot', () => {
  assert.deepEqual(
    table(fmtNum, [
      [0],
      [-0],
      [1234.5],
      [1234567.891, { digits: 2 }],
      [-1234.5],
      [-0.4],
      [999.5],
      [2.5],
      [0.5, { digits: 0 }],
      [1e15],
      [7, { sign: true }],
      [-7, { sign: true }],
      [0, { sign: true }],
    ]),
    [
      [0, null, '0'],
      [-0, null, '0'],
      [1234.5, null, '1,235'],
      [1234567.891, { digits: 2 }, '1,234,567.89'],
      [-1234.5, null, '−1,235'],
      [-0.4, null, '0'],
      [999.5, null, '1,000'],
      [2.5, null, '3'],
      [0.5, { digits: 0 }, '1'],
      [1e15, null, '1,000,000,000,000,000'],
      [7, { sign: true }, '+7'],
      [-7, { sign: true }, '−7'],
      [0, { sign: true }, '0'],
    ],
  );
});

test('fmtUsd snapshot (sign handling as test/edge-detail-format.test.js pins it)', () => {
  assert.deepEqual(
    table(fmtUsd, [
      [1234.5],
      [-3],
      [0],
      [-0.004],
      [0.004],
      [0.004, { floor: true }],
      [0.004, { floor: true, sign: true }],
      [1234.5, { sign: true }],
      [-1234.5, { sign: true }],
      [1234.5, { digits: 0 }],
      [0.125, { digits: 2 }],
      [1.005],
      [0.00005, { digits: 4 }],
      [12345678.9],
      ['42'],
    ]),
    [
      [1234.5, null, '$1,234.50'],
      [-3, null, '−$3.00'],
      [0, null, '$0.00'],
      [-0.004, null, '$0.00'],
      [0.004, null, '$0.00'],
      [0.004, { floor: true }, '<$0.01'],
      [0.004, { floor: true, sign: true }, '+<$0.01'],
      [1234.5, { sign: true }, '+$1,234.50'],
      [-1234.5, { sign: true }, '−$1,234.50'],
      [1234.5, { digits: 0 }, '$1,235'],
      [0.125, { digits: 2 }, '$0.13'],
      [1.005, null, '$1.00'], // binary float: 1.005 is 1.00499…, toFixed rounds down
      [0.00005, { digits: 4 }, '$0.0001'],
      [12345678.9, null, '$12,345,678.90'],
      ['42', null, '$42.00'],
    ],
  );
});

test('fmtUsdCompact snapshot', () => {
  assert.deepEqual([3_568_640, 820_000, 1_240_000_000, 42, 0, 999.6, -2_500_000].map(fmtUsdCompact), [
    '$3.6M',
    '$820K',
    '$1.2B',
    '$42',
    '$0',
    '$1000',
    '−$2.5M',
  ]);
});

test('fmtPct snapshot: "<1%" below 1%, explicit precision where the UI shows decimals', () => {
  assert.deepEqual(
    table(fmtPct, [
      [0.5],
      [0],
      [0.004],
      [0.0099],
      [0.01],
      [0.005],
      [0.995],
      [1],
      [-0.004],
      [-0.25],
      [0.997, { digits: 1 }],
      [0.0004, { digits: 1 }],
      [0.0004, { digits: 1, floor: false }],
      [0.07, { sign: true }],
      [-0.05, { sign: true, digits: 1 }],
      [0.004, { floor: false }],
      [0.125],
      [0.285],
      [12.5],
    ]),
    [
      [0.5, null, '50%'],
      [0, null, '0%'],
      [0.004, null, '<1%'],
      [0.0099, null, '<1%'],
      [0.01, null, '1%'],
      [0.005, null, '<1%'],
      [0.995, null, '100%'],
      [1, null, '100%'],
      [-0.004, null, '0%'],
      [-0.25, null, '−25%'],
      [0.997, { digits: 1 }, '99.7%'],
      [0.0004, { digits: 1 }, '<0.1%'],
      [0.0004, { digits: 1, floor: false }, '0.0%'],
      [0.07, { sign: true }, '+7%'],
      [-0.05, { sign: true, digits: 1 }, '−5.0%'],
      [0.004, { floor: false }, '0%'],
      [0.125, null, '13%'],
      [0.285, null, '28%'], // 0.285 * 100 = 28.499999…: binary float, not a rounding bug
      [12.5, null, '1,250%'],
    ],
  );
});

test('fmtRate snapshot: calibration prices / rates keep explicit precision, never "<1%"', () => {
  assert.deepEqual([0.534, 0.0053, 0.003, 0.01, 0.00995, 0.0099, 0.997, 1, 0, 0.00004, 0.00005, -0.0053, null, NaN].map(fmtRate), [
    '53.4%',
    '0.53%',
    '0.30%',
    '1.0%',
    '1.00%', // 0.995%: two decimals below 1% round up at the boundary
    '0.99%',
    '99.7%',
    '100.0%',
    '0.00%',
    '<0.01%',
    '<0.01%', // 0.005%
    '−0.53%',
    '—',
    '—',
  ]);
});

test('calibration rates on the track record bins and the Opportunities card / drawer use fmtRate, not fmtPct', () => {
  // PR 5.7: the record's bins are the ReliabilityDiagram dot plot (x = mean ask paid, y = observed rate), whose
  // readouts and data table format every rate with fmtRate
  const tr = readFileSync(new URL('../components/record/TrackRecord.tsx', import.meta.url), 'utf8');
  assert.match(tr, /price: b\.meanAsk as number,\s+rate: b\.observed\.rate,\s+lo: b\.observed\.lo,\s+hi: b\.observed\.hi/);
  const rd = readFileSync(new URL('../components/charts/ReliabilityDiagram.tsx', import.meta.url), 'utf8');
  const rates = rd.split('\n').filter((l) => /rows: bs\.map|priced \$\{|resolved \$\{fmt/.test(l));
  assert.ok(rates.length >= 2);
  for (const l of rates) {
    assert.doesNotMatch(l, /fmtPct\(/, l.trim());
    assert.match(l, /fmtRate\(/, l.trim());
  }
  // PR 5.3: the card's and the drawer's "resolved NO 99.7% (99.3–99.9) vs pay 98.2%" is built once, in
  // lib/opportunities-format.mjs statRiskLines, and the TSX renders that string
  const fmtLib = readFileSync(new URL('../lib/opportunities-format.mjs', import.meta.url), 'utf8');
  const fn = fmtLib.slice(fmtLib.indexOf('const rate1 ='), fmtLib.indexOf('export function bestTail'));
  assert.match(fn, /const rate1 = \(p\) => fmtRate\(p\);/);
  assert.doesNotMatch(fn, /fmtPct\(/);
  const opp = readFileSync(new URL('../components/opportunities/Opportunities.tsx', import.meta.url), 'utf8');
  assert.equal(opp.match(/statRiskLines\(it\)/g)?.length >= 2, true, 'card and drawer use the shared line');
  assert.doesNotMatch(opp, /fmtPct\(|fmtRate\(/, 'no rate formatted in the TSX');
});

test('fmtPp / fmtCents / fmtShares / fmtDec / fmtUnit snapshots', () => {
  assert.deepEqual(
    [0.07, -0.203, 0, 0.0004, -0.00004].map((v) => fmtPp(v)),
    ['+7.0pp', '−20.3pp', '0.0pp', '0.0pp', '0.0pp'],
  );
  assert.equal(fmtPp(0.012, { sign: false }), '1.2pp');
  assert.deepEqual(
    [0.012, -0.034, 0].map((v) => fmtPp(v, { space: true })),
    ['+1.2 pp', '−3.4 pp', '0.0 pp'],
  );
  assert.deepEqual(
    [0.0004, 0.08, 0, -0.0004, 0.12345].map((v) => fmtCents(v)),
    ['<0.1¢', '8.0¢', '0.0¢', '-0.0¢', '12.3¢'],
  );
  assert.deepEqual([100, 12.3456, 144016.26, 2060.86, 999.995, 0.5, -3.333, 0].map(fmtShares), [
    '100',
    '12.35',
    '144,016',
    '2,061',
    '1000',
    '0.5',
    '−3.33',
    '0',
  ]);
  assert.deepEqual([fmtDec(0.1234, 3), fmtDec(0.625), fmtDec(1234.5, 1)], ['0.123', '0.63', '1,234.5']);
  assert.deepEqual(
    [
      fmtUnit(2.1, 'T'),
      fmtUnit(1.04, '%'),
      fmtUnit(-0.5, '%'),
      fmtUnit(90, ''),
      fmtUnit(0.12, 'T', { sign: true }),
      fmtUnit(-0.12, 'B', { sign: true }),
      fmtUnit(1234.5, 'K'),
    ],
    ['$2.10T', '1.04%', '−0.50%', '$90.00', '+$0.12T', '−$0.12B', '$1,234.50K'],
  );
});

test('dates: "Dec 17, 14:47 UTC"; relative time for a title attribute', () => {
  assert.equal(fmtDateTime('2026-12-17T14:47:09.123Z'), 'Dec 17, 14:47 UTC');
  assert.equal(fmtDateTime('2026-01-02T03:04:59+00:00'), 'Jan 2, 03:04 UTC'); // truncates seconds, never rounds up
  assert.equal(fmtDateTime('2026-06-24T19:42:00-04:00'), 'Jun 24, 23:42 UTC'); // an offset is converted, not dropped
  assert.equal(fmtDateTime(Date.UTC(2026, 11, 31, 23, 59)), 'Dec 31, 23:59 UTC');
  assert.equal(fmtDateTime(new Date(Date.UTC(2027, 0, 1))), 'Jan 1, 00:00 UTC');
  assert.equal(fmtDateTime('2026-12-17T14:47:09Z', { year: true }), 'Dec 17, 2026, 14:47 UTC');
  const now = Date.parse('2026-12-17T15:00:00Z');
  assert.deepEqual(
    ['2026-12-17T14:59:40Z', '2026-12-17T14:47:00Z', '2026-12-17T12:00:00Z', '2026-12-14T15:00:00Z', '2026-12-17T19:00:00Z', 'nope'].map((t) =>
      fmtRelative(t, now),
    ),
    ['just now', '13 min ago', '3h ago', '3d ago', 'in 4h', ''],
  );
  assert.equal(fmtDay('2026-12-31'), 'Dec 31, 2026');
  assert.equal(fmtDay('2026-12-31T23:59:00Z'), 'Dec 31, 2026');
  assert.equal(fmtDay(null), DASH);
  assert.equal(fmtDayShort('2026-01-05'), 'Jan 5');
  assert.equal(fmtDayShort('2026-12-31', { year: true }), 'Dec 31, 2026');
  assert.equal(fmtDayShort('x'), 'x');
});

test('durations', () => {
  assert.deepEqual([30, 300, 7200, null].map(fmtAge), ['30s', '5m', '2h', DASH]);
  assert.deepEqual([0.04, 0, 3.25, 30, null].map(fmtDays), ['<0.1', '0.0', '3.3', '30', DASH]);
  assert.deepEqual([13, 310, 7250, null].map(fmtMinutes), ['13 min', '5h 10m', '5d 0h', DASH]);
});

test('fmt.mjs is client-safe: no env, no I/O, imports only pure core', () => {
  const src = readFileSync(new URL('../lib/fmt.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /process\.env|node:|@supabase|server-only|fetch\(/);
  const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['../core/timing/day.js']);
});

// ── grep: no local formatter in components/ or app/ ─────────────────────────────────────────────────────────────
const ROOT = fileURLToPath(new URL('..', import.meta.url));
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(name)) out.push(p);
  }
  return out;
}
const PATTERNS = [
  [/^\s*(?:export\s+)?(?:const|function)\s+(?:fmt|pct)\w*\s*[=(]/m, 'local fmt*/pct* helper'],
  [/^\s*(?:export\s+)?(?:const|function)\s+\w+\s*=\s*\([^)]*\)\s*(?::\s*[\w |]+)?=>[^\n]*(?:toFixed|toLocaleString)\(/m, 'local arrow formatter'],
  [/toLocale(?:Date|Time)?String\(/, 'toLocaleString'],
  [/Intl\.(?:NumberFormat|DateTimeFormat)/, 'Intl formatter'],
  [/replace\('T', ' '\)/, 'ISO date hack'],
  [/(?:\*\s*100\)\.toFixed\(\d\)|Math\.round\([^)]*\*\s*100\))\}?%/, 'percent by hand'],
  [/\$\{[^}]*\.toFixed\(\d\)\}\$?\{?unit/, 'unit money by hand'],
];
// SVG geometry uses toFixed for coordinates (not display text); those lines carry no '%' / '$' and match nothing above.
const ALLOW = new Map(); // path -> [what]: none today

test('components/ and app/ define no local number/date formatters (use lib/fmt.mjs)', () => {
  const files = ['components', 'app'].flatMap((d) => walk(join(ROOT, d))).map((p) => relative(ROOT, p));
  assert.ok(files.length > 40);
  const offenders = [];
  for (const p of files) {
    const src = readFileSync(join(ROOT, p), 'utf8');
    for (const [re, what] of PATTERNS) if (re.test(src) && !(ALLOW.get(p) ?? []).includes(what)) offenders.push(`${p}: ${what}`);
  }
  assert.deepEqual(offenders, []);
});

test('components import generic formatters from lib/fmt.mjs, not from the old homes', () => {
  const files = ['components', 'app'].flatMap((d) => walk(join(ROOT, d))).map((p) => relative(ROOT, p));
  const OLD =
    /import \{[^}]*\b(fmtCents|fmtPct|fmtDays|fmtAge|fmtUsd|fmtUsd2|fmtUsd4|fmtShares|fmtUtc|fmtMinutes|fmtVolHuman|fmtDateShort|fmtDay)\b[^}]*\} from '@\/lib\/(?!fmt\.mjs)[^']+'/;
  const offenders = files.filter((p) => OLD.test(readFileSync(join(ROOT, p), 'utf8')));
  assert.deepEqual(offenders, []);
});
