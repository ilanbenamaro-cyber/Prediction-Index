// test/csv-export.test.js — PR 6.3 CSV export: escaping and formula-injection guard, columns with hashes and versions,
// no summed rows, kind separation, the handler's auth / rate-limit / error order (fake auth, fake read, fake clock),
// the in-memory limiter, the middleware's 401 for API paths, and that the reads are the pages' cached readers (grep).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { csvCell, csvLine, csvStream, csvFilename } from '../lib/csv.mjs';
import { createRateLimiter } from '../lib/rate-limit.mjs';
import { makeExportHandler, EXPORT_RATE_LIMIT, EXPORT_RATE_WINDOW_MS } from '../lib/export-handler.mjs';
import { OPPS_COLUMNS, RECORD_COLUMNS, opportunityRows, trackRecordRows } from '../lib/export-format.mjs';
import { buildTrackRecord, trackRecordPage, RECORD_CSV_HREF } from '../lib/record-format.mjs';
import { OPPS_CSV_HREF } from '../lib/opportunities-format.mjs';
import { isApiPath, isNonSessionApiPath } from '../lib/cron-route-status.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const quiet = () => {};
const NOW = Date.parse('2026-12-19T12:00:00Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const ORIGIN = 'http://localhost:3000';
const H = (c) => c.repeat(16);

/** Parse CRLF CSV text (RFC 4180, quoted fields with "" escapes) into rows of strings. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += ch;
  }
  assert.equal(cell, '', 'CSV ends with CRLF');
  return rows;
}

// ── escaping ──
test('csvCell: RFC 4180 quoting (quotes doubled; comma, CR, LF quoted)', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('two\nlines'), '"two\nlines"');
  assert.equal(csvCell('cr\rhere'), '"cr\rhere"');
  assert.equal(csvCell('Will BTC hit $150k?'), 'Will BTC hit $150k?');
  assert.equal(csvCell('ünïcødé – ✓'), 'ünïcødé – ✓');
});

test('csvCell: formula injection guard on strings starting with = + - @ tab CR', () => {
  assert.equal(csvCell('=HYPERLINK("http://x","y")'), '"\'=HYPERLINK(""http://x"",""y"")"');
  assert.equal(csvCell('+1+2'), "'+1+2");
  assert.equal(csvCell('-2+3'), "'-2+3");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('\t=1'), "'\t=1");
  assert.equal(csvCell('\r=1'), '"\'\r=1"');
  assert.equal(csvCell('a=1'), 'a=1', 'only a leading character is dangerous');
});

test('csvCell: numbers stay numbers (a negative P&L is not prefixed); null, NaN, Infinity are empty', () => {
  assert.equal(csvCell(-1.25), '-1.25');
  assert.equal(csvCell(0), '0');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell(NaN), '');
  assert.equal(csvCell(Infinity), '');
  assert.equal(csvCell(true), 'true');
  assert.equal(csvCell(false), 'false');
});

test('csvLine: comma-joined, CRLF-terminated', () => {
  assert.equal(csvLine(['a', 1, null, 'x,y']), 'a,1,,"x,y"\r\n');
});

test('csvStream: UTF-8 bytes of the header then each row; round-trips through a CSV parser', async () => {
  async function* rows() {
    yield ['=evil', 'é'];
    yield [-1, 'a"b'];
  }
  const text = await new Response(csvStream(['h1', 'h2'], rows())).text();
  assert.equal(text, 'h1,h2\r\n\'=evil,é\r\n-1,"a""b"\r\n');
  assert.deepEqual(parseCsv(text), [
    ['h1', 'h2'],
    ["'=evil", 'é'],
    ['-1', 'a"b'],
  ]);
  const bytes = new Uint8Array(await new Response(csvStream(['é'], [])).arrayBuffer());
  assert.deepEqual([...bytes], [0xc3, 0xa9, 0x0d, 0x0a], 'UTF-8, no BOM');
});

test('csvStream: an error mid-stream errors the stream (never a silently short file) and is logged', async () => {
  const logged = [];
  function* rows() {
    yield ['ok'];
    throw new Error('boom');
  }
  const stream = csvStream(['h'], rows(), { onError: (e) => logged.push(e.message) });
  await assert.rejects(new Response(stream).text(), /boom/);
  assert.deepEqual(logged, ['boom']);
});

test('csvFilename: <base>-YYYY-MM-DD.csv (UTC day)', () => {
  assert.equal(csvFilename('opportunities', Date.parse('2026-12-19T23:59:59Z')), 'opportunities-2026-12-19.csv');
  assert.equal(csvFilename('track-record', Date.parse('2027-01-01T00:00:00Z')), 'track-record-2027-01-01.csv');
});

// ── opportunities rows ──
const edgeRow = (id, net, extra = {}) => ({
  edge: {
    id,
    family: 'threshold',
    eventTitle: '=Event "A"',
    eventSlug: 'event-a',
    legs: [
      { side: 'YES', question: 'Will X be above $10?', slug: 'x10' },
      { side: 'NO', question: 'Will X be above $5?', slug: 'x5' },
    ],
    net,
    netPerShare: net / 100,
    shares: 100,
    perShareCost: 0.97,
    daysToResolution: 12,
    annualized: 0.4,
    tradable: true,
    computedAt: iso(30_000),
    reason: null,
    ...extra,
  },
  leg_asks: [0.4, 0.57],
  first_seen_at: iso(3_600_000),
});
const calRow = (id, ev, extra = {}) => ({
  signal: {
    id,
    marketId: '555',
    question: 'Will Y happen?',
    eventTitle: 'Y',
    eventSlug: 'event-y',
    slug: 'y',
    side: 'NO',
    ask: 0.3,
    bin: { rate: 0.2, lo: 0.15, hi: 0.25, n: 420 },
    binKey: 'crypto|3|short',
    binsVersion: H('b'),
    evPerShare: ev,
    shares: 50,
    perShareCost: 0.3,
    daysToEnd: 2,
    tradable: true,
    computedAt: iso(30_000),
    reason: null,
    ...extra,
  },
  first_seen_at: iso(7_200_000),
});
const OPPS = {
  edgeRows: [
    edgeRow(H('1'), 1.5),
    edgeRow(H('2'), 9.25),
    edgeRow(H('3'), -0.1, { tradable: false, reason: 'net_not_positive' }),
    edgeRow(H('4'), 4, { computedAt: iso(10 * 60_000) }),
  ],
  calRows: [calRow(H('a'), 0.04), calRow(H('c'), 0.09, { tradable: false, reason: 'below_min_order' })],
  openedEdges: new Map(),
  openedCal: new Map(),
  asOf: iso(5_000),
};
const META = { nowMs: NOW, origin: ORIGIN, edgeSchemaVersion: '1.2.0', signalSchemaVersion: '1.4.0' };
const col = (name) => OPPS_COLUMNS.indexOf(name);

test('opportunities: one row per edge/signal, every row as wide as the header, guaranteed first then statistical', () => {
  const rows = opportunityRows(OPPS, META);
  assert.equal(rows.length, 6, 'nothing filtered out (dust, untradable, stale listed with flags)');
  for (const r of rows) assert.equal(r.length, OPPS_COLUMNS.length);
  assert.deepEqual(
    rows.map((r) => r[col('kind')]),
    ['guaranteed', 'guaranteed', 'guaranteed', 'guaranteed', 'statistical', 'statistical'],
  );
  // tradable first, then by its own money column
  assert.deepEqual(
    rows.slice(0, 4).map((r) => r[col('id')]),
    [H('2'), H('1'), H('4'), H('3')],
  );
  assert.deepEqual(
    rows.slice(4).map((r) => r[col('id')]),
    [H('a'), H('c')],
  );
});

test('opportunities: hashes, versions and as-of on every row', () => {
  const rows = opportunityRows(OPPS, META);
  for (const r of rows) {
    assert.match(String(r[col('id')]), /^[0-9a-f]{16}$/);
    assert.ok(r[col('schema_version')], 'schema_version');
    assert.equal(r[col('read_at')], OPPS.asOf);
    assert.ok(Date.parse(String(r[col('computed_at')])), 'computed_at');
    assert.match(String(r[col('verify_url')]), /^http:\/\/localhost:3000\/(edge|calibration)\//);
  }
  const g = rows.filter((r) => r[col('kind')] === 'guaranteed');
  const s = rows.filter((r) => r[col('kind')] === 'statistical');
  for (const r of g) {
    assert.equal(r[col('schema_version')], '1.2.0');
    assert.equal(r[col('bins_version')], null);
  }
  for (const r of s) {
    assert.equal(r[col('schema_version')], '1.4.0');
    assert.equal(r[col('bins_version')], H('b'));
    assert.equal(r[col('bin_key')], 'crypto|3|short');
  }
});

test('opportunities: guaranteed $ and statistical EV never share a column; a stale edge is not tradable', () => {
  const rows = opportunityRows(OPPS, META);
  for (const r of rows) {
    if (r[col('kind')] === 'guaranteed') {
      assert.equal(typeof r[col('net_usd')], 'number');
      assert.equal(r[col('ev_usd')], null);
      assert.equal(r[col('ev_per_share')], null);
    } else {
      assert.equal(r[col('net_usd')], null);
      assert.equal(r[col('net_per_share')], null);
      assert.equal(typeof r[col('ev_usd')], 'number');
    }
  }
  const stale = rows.find((r) => r[col('id')] === H('4'));
  assert.equal(stale[col('stale')], true);
  assert.equal(stale[col('tradable')], false, 'stale never tradable (D31)');
  const dust = rows.find((r) => r[col('id')] === H('3'));
  assert.equal(dust[col('dust')], true);
  assert.equal(dust[col('reason')], 'net_not_positive');
});

test('opportunities: no total / summary row anywhere (header and data)', () => {
  const rows = opportunityRows(OPPS, META);
  assert.equal(
    OPPS_COLUMNS.some((c) => /total|sum/i.test(c)),
    false,
  );
  for (const r of rows) {
    assert.ok(['guaranteed', 'statistical'].includes(r[col('kind')]));
    assert.ok(r[col('id')], 'every row is one edge or signal');
    assert.equal(
      r.some((c) => typeof c === 'string' && /^total\b/i.test(c)),
      false,
    );
  }
  const ids = new Set(rows.map((r) => r[col('id')]));
  assert.equal(ids.size, rows.length);
});

test('opportunities: an injected market title is neutralised in the CSV text', async () => {
  const text = await new Response(csvStream(OPPS_COLUMNS, opportunityRows(OPPS, META))).text();
  const parsed = parseCsv(text);
  assert.deepEqual(parsed[0], [...OPPS_COLUMNS]);
  assert.equal(parsed[1][col('title')], `'=Event "A"`);
  assert.equal(parsed.length, 7);
});

test('opportunities: empty list → header only', async () => {
  const text = await new Response(csvStream(OPPS_COLUMNS, opportunityRows({ edgeRows: [], calRows: [], asOf: iso(0) }, META))).text();
  assert.equal(text, `${OPPS_COLUMNS.join(',')}\r\n`);
});

// ── track-record rows ──
const scoreRow = (id, kind, basis, status, extra = {}) => ({
  id,
  kind,
  signal_id: H(String(id)),
  basis,
  event_seq: 1,
  status,
  reason: status === 'excluded' ? 'bad_payload' : null,
  resolution_sha256: 'f'.repeat(64),
  shares: 10,
  cost: 9.5,
  fees: 0.1,
  paid: 10,
  pnl: 0.4,
  ret: 0.04,
  promised_met: kind === 'edge' ? true : null,
  won: kind === 'calibration' ? false : null,
  scored_at: iso(id * 3_600_000),
  supersedes: null,
  ...extra,
});
function recordModel() {
  const scores = [
    scoreRow(1, 'edge', 'qualified', 'scored'),
    scoreRow(2, 'calibration', 'qualified', 'scored', { pnl: -3 }),
    scoreRow(3, 'calibration', 'anchor', 'void'),
    scoreRow(4, 'edge', 'qualified', 'excluded'),
  ];
  const displays = new Map([
    [1, { v: 2, eventTitle: 'Edge event', family: 'threshold', booksSha256: 'd'.repeat(64) }],
    [2, { v: 2, question: 'Cal market?', marketId: '9', booksSha256: 'e'.repeat(64), binsVersion: H('b'), binKey: 'k' }],
    [3, { v: 2, question: 'Anchor market?', marketId: '8', binsVersion: H('9') }],
    [4, { v: 2, eventTitle: 'Excluded event' }],
  ]);
  const counts = { edgeOpen: 0, calibrationOpen: 0, notCountedLogged: 0, missingDisplay: 0, countedAnchorKeys: [] };
  return buildTrackRecord({ scores, displays, counts });
}
const rcol = (name) => RECORD_COLUMNS.indexOf(name);
const pagesOf = (v, status, readAt) => {
  const p = trackRecordPage(v, 1, { kind: 'all', status }, { asOf: readAt, source: 'display' });
  return [{ rows: p.table.rows, readAt: p.asOf }];
};

test('record model: statistical rows carry binsVersion (PR 6.3), edges null', () => {
  const v = recordModel();
  const cal = v.scored.find((r) => r.kind === 'calibration');
  assert.equal(cal.binsVersion, H('b'));
  assert.equal(v.scored.find((r) => r.kind === 'edge').binsVersion, null);
  assert.equal(v.notCounted[0].binsVersion, H('9'));
});

test('track record: counted (guaranteed, statistical) then not-counted; hashes and versions on every row; no total', () => {
  const v = recordModel();
  const readAt = iso(60_000);
  const rows = trackRecordRows([...pagesOf(v, 'counted', readAt), ...pagesOf(v, 'not-counted', readAt)], { origin: ORIGIN });
  assert.equal(rows.length, 4);
  for (const r of rows) assert.equal(r.length, RECORD_COLUMNS.length);
  assert.deepEqual(
    rows.map((r) => [r[rcol('kind')], r[rcol('counted')]]),
    [
      ['guaranteed', true],
      ['guaranteed', true],
      ['statistical', true],
      ['statistical', false],
    ],
  );
  for (const r of rows) {
    assert.equal(r[rcol('resolution_sha256')], 'f'.repeat(64));
    assert.equal(r[rcol('read_at')], readAt);
    assert.match(String(r[rcol('signal_id')]), /^[0-9a-f]{16}$/);
  }
  const cal = rows.find((r) => r[rcol('kind')] === 'statistical' && r[rcol('counted')]);
  assert.equal(cal[rcol('books_sha256')], 'e'.repeat(64));
  assert.equal(cal[rcol('bins_version')], H('b'));
  assert.equal(cal[rcol('pnl_usd')], -3, 'a loss stays a negative number');
  assert.equal(cal[rcol('verify_url')], `${ORIGIN}/calibration/9`);
  assert.equal(
    RECORD_COLUMNS.some((c) => /total|sum/i.test(c)),
    false,
  );
  assert.equal(new Set(rows.map((r) => `${r[rcol('kind')]}|${r[rcol('signal_id')]}|${r[rcol('counted')]}`)).size, rows.length);
});

test('track record: a row seen on two cached pages is written once', () => {
  const v = recordModel();
  const page = pagesOf(v, 'counted', iso(0))[0];
  const rows = trackRecordRows([page, { rows: page.rows.slice(0, 1), readAt: iso(1000) }], { origin: ORIGIN });
  assert.equal(rows.length, page.rows.length);
});

// ── handler ──
const okLimiter = { take: () => ({ ok: true }) };
const rowsRead = async () => [['a', 1]];
const req = (path = '/api/export/opportunities.csv') => new Request(`${ORIGIN}${path}`);

test('handler: no session → 401 JSON no-store, and the read never runs', async () => {
  let reads = 0;
  const GET = makeExportHandler({
    name: 'opportunities',
    columns: ['h1', 'h2'],
    getUserId: async () => null,
    limiter: okLimiter,
    read: async () => {
      reads++;
      return [];
    },
    log: quiet,
  });
  const res = await GET(req());
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'unauthorized' });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal(reads, 0);
});

test('handler: auth server failure → 500 with a ref (not treated as signed out)', async () => {
  const GET = makeExportHandler({
    name: 'x',
    columns: ['h'],
    getUserId: async () => {
      throw new Error('auth down');
    },
    limiter: okLimiter,
    read: rowsRead,
    log: quiet,
  });
  const res = await GET(req());
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.error, 'internal');
  assert.match(body.ref, /^[0-9a-f]{8}$/);
});

test('handler: signed in → 200 text/csv attachment with a dated filename, no-store, streamed body', async () => {
  const GET = makeExportHandler({
    name: 'opportunities',
    columns: ['h1', 'h2'],
    getUserId: async () => 'u1',
    limiter: okLimiter,
    read: rowsRead,
    now: () => NOW,
    log: quiet,
  });
  const res = await GET(req());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="opportunities-2026-12-19.csv"');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.ok(res.body instanceof ReadableStream);
  assert.equal(await res.text(), 'h1,h2\r\na,1\r\n');
});

test('handler: a read error → 500 JSON with a ref, no partial CSV', async () => {
  const logs = [];
  const GET = makeExportHandler({
    name: 'track-record',
    columns: ['h'],
    getUserId: async () => 'u1',
    limiter: okLimiter,
    read: async () => {
      throw new Error('db down');
    },
    log: (...a) => logs.push(a.join(' ')),
  });
  const res = await GET(req());
  assert.equal(res.status, 500);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.match(body.ref, /^[0-9a-f]{8}$/);
  assert.ok(
    logs.some((l) => l.includes(body.ref) && l.includes('db down')),
    'the detail is logged under the ref, never returned',
  );
  assert.doesNotMatch(JSON.stringify(body), /db down/);
});

test('handler: 10 per user per minute → 429 with Retry-After; other users unaffected; the window slides', async () => {
  let t = NOW;
  const limiter = createRateLimiter({ limit: EXPORT_RATE_LIMIT, windowMs: EXPORT_RATE_WINDOW_MS, now: () => t });
  const handler = (uid) =>
    makeExportHandler({ name: 'x', columns: ['h'], getUserId: async () => uid, limiter, read: async () => [], now: () => t, log: quiet });
  for (let i = 0; i < 10; i++) assert.equal((await handler('u1')(req())).status, 200, `request ${i + 1}`);
  const limited = await handler('u1')(req());
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal(limited.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await limited.json(), { error: 'rate_limited', retryAfterS: 60 });
  assert.equal((await handler('u2')(req())).status, 200, 'per user');
  t += 60_000;
  assert.equal((await handler('u1')(req())).status, 200, 'window slid');
});

// ── rate limiter ──
test('rate limiter: limit within the window, Retry-After from the oldest hit, denied hits not recorded', () => {
  let t = 0;
  const l = createRateLimiter({ limit: 3, windowMs: 10_000, now: () => t });
  assert.deepEqual(l.take('a'), { ok: true, remaining: 2 });
  t = 4000;
  l.take('a');
  t = 5000;
  l.take('a');
  t = 6000;
  assert.deepEqual(l.take('a'), { ok: false, retryAfterS: 4 });
  t = 9000;
  assert.deepEqual(l.take('a'), { ok: false, retryAfterS: 1 });
  t = 10_000;
  assert.equal(l.take('a').ok, true, 'the first hit left the window; the denied ones never counted');
  assert.equal(l.take('a').ok, false);
});

test('rate limiter: memory bounded by maxKeys (expired keys dropped first, then the oldest)', () => {
  let t = 0;
  const l = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 2, now: () => t });
  l.take('a');
  l.take('b');
  t = 2000;
  l.take('c');
  assert.equal(l.size(), 1, 'a and b expired and were dropped');
  l.take('d');
  l.take('e');
  assert.equal(l.size(), 2);
  assert.throws(() => createRateLimiter({ limit: 0, windowMs: 1 }), /limit/);
  assert.throws(() => createRateLimiter({ limit: 1, windowMs: 0 }), /windowMs/);
});

// ── auth gate ──
test('middleware: the export paths are session-gated (not exempt); unauthenticated /api/ paths get 401 JSON', () => {
  for (const p of ['/api/export/opportunities.csv', '/api/export/track-record.csv', '/api/search']) {
    assert.equal(isNonSessionApiPath(p), false, p);
    assert.equal(isApiPath(p), true, p);
  }
  for (const p of ['/', '/apix', '/track-record', '/api-docs']) assert.equal(isApiPath(p), false, p);
  const src = read('middleware.ts');
  // PR 6.1 adds the public allow-list to the same condition (exact paths, lib/public-paths.mjs)
  const gate = src.slice(src.indexOf('if (!user && !isAuthRoute && !isNonSessionApi'));
  assert.match(
    gate,
    /^if \(!user && !isAuthRoute && !isNonSessionApi && !isPublicPath\(pathname, flags\)\) \{\s+if \(isApiPath\(pathname\)\) \{\s+return new NextResponse\(JSON\.stringify\(\{ error: 'unauthorized' \}\), \{\s+status: 401,/,
  );
  assert.match(gate, /'cache-control': 'no-store'/);
});

// ── reads reuse the pages' cached functions (no new DB query path) ──
test('reads: the exports call readOpportunities / readTrackRecordPage and issue no query of their own', () => {
  const r = read('lib/export-read.mjs');
  assert.match(r, /import \{ readOpportunities \} from '\.\/opportunities-read\.mjs';/);
  assert.match(r, /import \{ readTrackRecordPage \} from '\.\/record-read\.mjs';/);
  assert.match(r, /await readOpportunities\(\)/);
  assert.match(r, /await readTrackRecordPage\(p, 'all', status\)/);
  for (const f of [
    'lib/export-read.mjs',
    'lib/export-format.mjs',
    'lib/export-handler.mjs',
    'lib/csv.mjs',
    'app/api/export/opportunities.csv/route.ts',
    'app/api/export/track-record.csv/route.ts',
  ]) {
    const src = read(f);
    assert.doesNotMatch(src, /\.from\(|\.rpc\(|serviceClient|createServiceClient|SUPABASE_SERVICE_ROLE/, `${f} reads nothing directly`);
  }
  for (const [route, fn] of [
    ['opportunities', 'readOpportunitiesExport'],
    ['track-record', 'readTrackRecordExport'],
  ]) {
    const src = read(`app/api/export/${route}.csv/route.ts`);
    assert.match(src, new RegExp(`read: ${fn},`));
    assert.match(src, /getUserId: exportUserId,/);
    assert.match(src, /limiter: exportLimiter,/);
  }
  assert.match(read('lib/export-auth.ts'), /supabase\.auth\.getUser\(\)/, 'a live getUser() check');
  // the cached readers are still the unstable_cache entries the pages use
  assert.match(read('lib/opportunities-read.mjs'), /const cachedList = unstable_cache\(/);
  assert.match(read('lib/record-read.mjs'), /const cachedPage = unstable_cache\(/);
});

test('links: the track-record header and the home table link the exports', () => {
  assert.equal(RECORD_CSV_HREF, '/api/export/track-record.csv');
  assert.equal(OPPS_CSV_HREF, '/api/export/opportunities.csv');
  const home = read('components/opportunities/HomeView.tsx');
  assert.match(home, /<a className="opp-csv" href=\{OPPS_CSV_HREF\} data-field="opps-csv">/);
});
