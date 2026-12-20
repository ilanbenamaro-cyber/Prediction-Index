// test/no-default-market.test.js — CQ P1-3 / D3: core/ has NO implicit default market.
//
// Guards: (1) no market literal for the pinned record in core/ JS (its data lives only in
// core/markets/*.json); (2) every core/fetch.js entry point throws on a missing config BEFORE any
// network I/O; (3) one `$X` parse pattern, equal to the pinned config's frozen copy (D2);
// (4) the record's asset block, built from the pinned config, equals the former hardcoded ASSET.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as fetchMod from '../core/fetch.js';
import { loadMarketConfig, assetOf, SURVIVAL_PARSE_PATTERN, SURVIVAL_PARSE_RE, requireConfig } from '../core/market-config.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test('grep: no "spacex" literal (case-insensitive) in any core/ JS module (core/markets/ data is allowed)', () => {
  const coreDir = join(ROOT, 'core');
  const files = walk(coreDir)
    .filter((p) => /\.(?:js|mjs|cjs)$/.test(p))
    .filter((p) => !relative(coreDir, p).startsWith('markets/'));
  assert.ok(
    files.some((p) => p.endsWith('core/fetch.js')),
    'the scan must include core/fetch.js',
  );
  const hits = [];
  for (const p of files) {
    readFileSync(p, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/spacex/i.test(line)) hits.push(`${relative(ROOT, p)}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(hits, [], `market literal in core/ JS:\n${hits.join('\n')}`);
});

// Any network call during these checks is a failure: the throw must come first.
const prev = fetchMod.setHttpTransport({
  getJson: async (url) => {
    throw new Error(`unexpected network GET ${url}`);
  },
  postJson: async (url) => {
    throw new Error(`unexpected network POST ${url}`);
  },
});
after(() => fetchMod.setHttpTransport(prev));

const ENTRY_POINTS = [
  'fetchMarketMeta',
  'fetchLiveSnapshot',
  'fetchEventStatus',
  'fetchBinaryMeta',
  'fetchBinaryStatus',
  'fetchBinarySnapshot',
  'fetchBucketMeta',
  'fetchBucketStatus',
  'fetchBucketPmfSnapshot',
  'fetchTouchMeta',
  'fetchTouchStatus',
  'fetchTouchSnapshot',
  'fetchCategoricalMeta',
  'fetchCategoricalStatus',
  'fetchCategoricalSnapshot',
];

for (const name of ENTRY_POINTS) {
  test(`${name} throws on a missing config before any network I/O`, async () => {
    assert.equal(typeof fetchMod[name], 'function', `${name} is exported`);
    for (const bad of [undefined, null, {}]) {
      await assert.rejects(() => fetchMod[name](bad), /MarketConfig with an event_slug is required/);
    }
  });
}

test('ENDPOINTS carries no default gamma URL; gammaUrl builds it from the slug', () => {
  assert.equal('gamma' in fetchMod.ENDPOINTS, false);
  assert.equal('ASSET' in fetchMod, false, 'ASSET is no longer exported from core/fetch.js');
  assert.equal(fetchMod.gammaUrl('a b'), 'https://gamma-api.polymarket.com/events?slug=a%20b');
});

test('requireConfig returns the config when it has an event_slug', () => {
  const c = { event_slug: 'x' };
  assert.equal(requireConfig(c, 'f'), c);
});

test("one SURVIVAL_PARSE_PATTERN, equal to the pinned config's frozen parse_pattern (D2)", () => {
  assert.equal(SURVIVAL_PARSE_PATTERN, '\\$(\\d+\\.?\\d*)');
  assert.equal(SURVIVAL_PARSE_PATTERN, loadMarketConfig('spacex').threshold.parse_pattern);
  assert.equal(SURVIVAL_PARSE_RE.source, new RegExp(SURVIVAL_PARSE_PATTERN).source);
  assert.equal(SURVIVAL_PARSE_RE.global, false); // no lastIndex state across .test() calls
  assert.equal('Will it close above $1.8T?'.match(SURVIVAL_PARSE_RE)[1], '1.8');
});

test('grep: the `$X` regex literal is defined only in core/market-config.js', () => {
  const literal = '/\\$(\\d+\\.?\\d*)/';
  const roots = ['core', 'lib', 'app', 'components', 'scripts'].map((d) => join(ROOT, d));
  // (the root api.js was scanned here too until the v1 pipeline was deleted, CQ P1-7)
  const files = roots.flatMap((d) => walk(d)).filter((p) => /\.(?:js|mjs|cjs|ts|tsx)$/.test(p));
  const hits = files.filter((p) => readFileSync(p, 'utf8').includes(literal)).map((p) => relative(ROOT, p));
  assert.deepEqual(hits, []);
});

test('assetOf(pinned config) reproduces the former hardcoded ASSET exactly', () => {
  assert.deepEqual(assetOf(loadMarketConfig('spacex')), {
    id: 'spacex-ipo-market-cap',
    name: 'SpaceX IPO closing market cap',
    platform: 'polymarket',
    market_url: 'https://polymarket.com/event/spacex-ipo-closing-market-cap-above',
    resolves: '2027-12-31',
  });
});
