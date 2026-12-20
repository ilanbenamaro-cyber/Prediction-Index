// test/search-format.test.js — the search box's states (PR 5.4, VX P1-12): a failed search is an error line with the
// server's reference (never "no results"), an empty one names what search covers, a board we don't price stays listed
// with a label, and the route asks gamma for active events with a larger page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { searchOutcome, searchErrorText, searchEmptyText, typeLabel, typeNote, SEARCH_LIMIT, TYPE_LABEL } from '../lib/search-format.mjs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('searchOutcome: a non-2xx or a body without results is an error, carrying the server ref when there is one', () => {
  assert.deepEqual(searchOutcome(502, { results: [], error: 'internal', ref: 'a1b2c3' }), { kind: 'error', ref: 'a1b2c3' });
  assert.deepEqual(searchOutcome(500, null), { kind: 'error', ref: null });
  assert.deepEqual(searchOutcome(200, { nope: 1 }), { kind: 'error', ref: null });
  assert.deepEqual(searchOutcome(200, { results: [] }), { kind: 'results', results: [] });
  assert.deepEqual(searchOutcome(200, { results: [{ slug: 'x' }] }).kind, 'results');
});

test('error and empty copy: the reference is quoted; the empty state names what is covered', () => {
  assert.match(searchErrorText('a1b2c3'), /reference a1b2c3/);
  assert.match(searchErrorText(null), /did not reach the server/);
  const empty = searchEmptyText(' nba ');
  assert.match(empty, /No open Polymarket markets match “nba”/);
  assert.match(empty, /covers open Polymarket events/);
  assert.match(empty, /finished markets are left out/);
  assert.doesNotMatch(empty, /no markets found/i);
});

test('type labels: every shape has one; an unpriced or unclassifiable board keeps a "Not priced" label with a reason', () => {
  for (const t of ['binary', 'survival', 'bucket_pmf', 'directional_touch', 'categorical', 'deadline_cdf']) {
    assert.ok(TYPE_LABEL[t], t);
    assert.equal(typeNote(t), null);
  }
  assert.equal(typeLabel('unsupported'), 'Not priced');
  assert.equal(typeLabel(null), 'Not priced');
  assert.match(typeNote(null), /do not price it/);
});

test('the route asks gamma for active events, a larger page, and labels an unclassifiable board instead of dropping it', () => {
  const src = read('app/api/search/route.ts');
  assert.ok(SEARCH_LIMIT > 8);
  assert.match(src, /const LIMIT = SEARCH_LIMIT;/);
  assert.match(src, /events_status=active/);
  assert.match(src, /return 'unsupported';/);
  assert.doesNotMatch(src, /\.filter\(\(r\) => r\.type/, 'no result is hidden for its type');
});

test('MarketSearch: no swallowing catch; errors and empties render their own lines', () => {
  const src = read('components/zones/MarketSearch.tsx');
  assert.doesNotMatch(src, /catch \{/, 'a bare catch {} swallowed failures as "no markets found"');
  assert.match(src, /data-field="search-error"/);
  assert.match(src, /role="alert"/);
  assert.match(src, /searchEmptyText\(query\)/);
  assert.doesNotMatch(src, /no markets found/);
});
