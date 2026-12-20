// scripts/dry/shape-scan.mjs — READ-ONLY router pass over every OPEN gamma event (no env, no DB, no writes).
// Walks gamma /events/keyset (closed=false&active=true, the same feed /api/universe walks), keeps each event's FULL
// markets list (closed legs included, as /events?slug= returns them) and prints the shape marketShapeFromEvent assigns
// (no prior proof: a fresh compute's view). Boards with < 2 legs route 'binary' and are counted too.
// Usage:
//   node scripts/dry/shape-scan.mjs [--json out.json] [--save-events events.ndjson.gz] [--now ISO]
//   node scripts/dry/shape-scan.mjs --from-events events.ndjson.gz [--now ISO] [--json out.json]
//   node scripts/dry/shape-scan.mjs --diff before.json after.json   (prints the boards whose shape changed)
// --save-events stores the walked events (only the fields the routers read) so a before/after pair can be run on the
// SAME input; --now pins the proof clock (defaults to the saved walk time on replay, else now).
import { createReadStream, createWriteStream, readFileSync, writeFileSync } from 'node:fs';
import { createGzip, createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { marketShapeFromEvent } from '../../core/fetch.js';
import { requestJson, withRetry } from '../../lib/ingest/http.mjs';

const UA = 'prediction-index/1.0 (shape scan, read-only)';
const GAMMA = 'https://gamma-api.polymarket.com';
const MAX_PAGES = 1000;
const EVENT_KEYS = ['id', 'slug', 'title', 'negRisk', 'endDate'];
const MARKET_KEYS = [
  'id',
  'slug',
  'question',
  'groupItemTitle',
  'description',
  'resolutionSource',
  'active',
  'closed',
  'acceptingOrders',
  'endDate',
  'outcomes',
  'outcomePrices',
  'clobTokenIds',
  'volumeNum',
  'volume',
  'createdAt',
  'startDate',
  'umaResolutionStatus',
];

const die = (msg) => {
  console.error(`shape-scan: ${msg}`);
  process.exit(1);
};
const KNOWN = ['--json', '--save-events', '--from-events', '--now', '--diff'];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!KNOWN.includes(a)) die(`unknown argument ${a}`);
  const n = a === '--diff' ? 2 : 1;
  for (let k = 1; k <= n; k++) if (argv[i + k] == null || argv[i + k].startsWith('--')) die(`${a} needs ${n} value(s)`);
  i += n;
}
const arg = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : null;
};

function pick(o, keys) {
  const out = {};
  for (const k of keys) if (o?.[k] !== undefined) out[k] = o[k];
  return out;
}
const slim = (ev) => ({ ...pick(ev, EVENT_KEYS), markets: (ev.markets ?? []).map((m) => pick(m, MARKET_KEYS)) });

if (argv.includes('--diff')) {
  const i = argv.indexOf('--diff');
  const [a, b] = [argv[i + 1], argv[i + 2]].map((p) => JSON.parse(readFileSync(p, 'utf8')));
  const changed = [];
  for (const [slug, r] of Object.entries(b.shapes)) {
    const old = a.shapes[slug];
    if (old && old.shape !== r.shape) changed.push({ slug, from: old.shape, to: r.shape, legs: r.legs, title: r.title });
  }
  const onlyA = Object.keys(a.shapes).filter((s) => !(s in b.shapes));
  const onlyB = Object.keys(b.shapes).filter((s) => !(s in a.shapes));
  const byPair = {};
  for (const c of changed) byPair[`${c.from} -> ${c.to}`] = (byPair[`${c.from} -> ${c.to}`] ?? 0) + 1;
  console.log(JSON.stringify({ changed: changed.length, byPair, onlyBefore: onlyA.length, onlyAfter: onlyB.length, boards: changed }, null, 2));
  process.exit(0);
}

async function* walkLive() {
  let cursor = null;
  const seen = new Set();
  for (let page = 0; page < MAX_PAGES; page++) {
    const qs = new URLSearchParams({ closed: 'false', active: 'true', limit: '100' });
    if (cursor) qs.set('after_cursor', cursor);
    const url = `${GAMMA}/events/keyset?${qs}`;
    let body;
    try {
      // the shared client: 3 tries on 429/5xx/network, linear 1.5 s backoff
      body = await withRetry(() => requestJson(fetch, 'gamma /events/keyset', url, { headers: { 'User-Agent': UA } }), { tries: 3, delayMs: 1500 });
    } catch (e) {
      die(`gamma keyset page ${page}: ${e.message}`);
    }
    if (!body || !Array.isArray(body.events)) die('gamma /events/keyset returned no events array');
    for (const ev of body.events) yield slim(ev);
    cursor = body.next_cursor || null;
    if (!cursor) return;
    if (seen.has(cursor)) die(`gamma keyset repeated cursor ${cursor}`);
    seen.add(cursor);
  }
  die(`paging exceeded ${MAX_PAGES} pages`);
}

async function* walkFile(path) {
  const rl = createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity });
  let first = true;
  for await (const line of rl) {
    if (!line.trim()) continue;
    const o = JSON.parse(line);
    if (first) {
      first = false;
      if (o.__header) {
        /** @type {any} */ (walkFile).header = o;
        continue;
      }
    } // header kept on the function
    yield o;
  }
}

const fromPath = arg('--from-events');
const savePath = arg('--save-events');
const walkedAt = new Date().toISOString();
let saver = null;
if (savePath) {
  const gz = createGzip();
  gz.pipe(createWriteStream(savePath));
  saver = gz;
  saver.write(`${JSON.stringify({ __header: true, walkedAt })}\n`);
}

const t0 = Date.now();
const shapes = {};
const counts = {};
let events = 0,
  noSlug = 0,
  errors = 0;
let NOW = arg('--now') ? Date.parse(arg('--now')) : null;
if (arg('--now') && !Number.isFinite(NOW)) die('--now must be an ISO time');

// the proof's logs (end_date_mismatch / cleared) are expected noise for a scan: count, don't print
const realWarn = console.warn,
  realErr = console.error;
let warns = 0;
console.warn = () => {
  warns++;
};

const source = fromPath ? walkFile(fromPath) : walkLive();
for await (const ev of source) {
  if (NOW == null) NOW = fromPath && /** @type {any} */ (walkFile).header?.walkedAt ? Date.parse(/** @type {any} */ (walkFile).header.walkedAt) : Date.now();
  events++;
  if (saver) saver.write(`${JSON.stringify(ev)}\n`);
  const slug = ev.slug ?? null;
  if (!slug) {
    noSlug++;
    continue;
  }
  if (!Array.isArray(ev.markets) || ev.markets.length === 0) continue;
  let shape;
  try {
    console.error = () => {
      errors++;
    };
    shape = marketShapeFromEvent(ev, null, NOW).shape;
  } catch (e) {
    shape = `error:${String(e?.message ?? e).slice(0, 80)}`;
  } finally {
    console.error = realErr;
  }
  counts[shape] = (counts[shape] ?? 0) + 1;
  shapes[slug] = { shape, legs: ev.markets.length, title: ev.title ?? null };
}
console.warn = realWarn;
if (saver) await new Promise((r) => saver.end(r));

const report = {
  at: walkedAt,
  source: fromPath ?? 'live gamma /events/keyset closed=false&active=true',
  now: new Date(NOW).toISOString(),
  walkMs: Date.now() - t0,
  events,
  noSlug,
  proofWarnings: warns,
  proofErrors: errors,
  counts,
  shapes,
};
const out = arg('--json');
if (out) writeFileSync(out, JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, shapes: undefined, json: out ?? null }, null, 2));
