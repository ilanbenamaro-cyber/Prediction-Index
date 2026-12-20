// test/track-record-page.test.js — static guards for /track-record (PR 1.5): cached display read, "as of HH:MM UTC",
// ErrorState with a safeError ref (no raw error text in JSX), and the shared ErrorState component.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('page: reads the cached page model only, shows "as of", renders ErrorState with a safeError ref', () => {
  const src = read('app/(record)/track-record/page.tsx');
  assert.match(src, /import \{ readTrackRecordPage \} from '@\/lib\/record-read\.mjs';/);
  assert.doesNotMatch(src, /readTrackRecord\b|readSignalLogs|record-store|record-page-read/);
  assert.match(src, /const \{ ref \} = safeError\(e, 'track-record'\);/);
  assert.match(src, /<ErrorState title="Track record unavailable" errorRef=\{ref\} retryHref="\/track-record" \/>/);
  assert.doesNotMatch(src, /\.message|\{error\}|String\(e\)/); // no raw error text anywhere in the page
  // PR 6.1: a signed-out visitor's status filter is clamped (no hypothetical rows) before the same cached read
  assert.match(src, /const status = member \? one\(raw\.status\) : publicStatusParam\(one\(raw\.status\)\);/);
  assert.match(src, /readTrackRecordPage\(one\(raw\.p\), one\(raw\.kind\), status\)/);
  assert.match(src, /v = member \? page : publicTrackRecordPage\(page\);/);
  assert.match(src, /<TrackRecordView v=\{v\} \/>/);
  // the body lives in the view (PR 5.0, so the UI gallery renders it from fixtures)
  const view = read('components/record/TrackRecordView.tsx');
  assert.match(view, /as of \{asOfUtc\(v\.asOf\) \?\? '—'\}/);
  assert.match(view, /data-field="record-display-pending"/);
  assert.doesNotMatch(view, /\.message|\{error\}|String\(e\)/);
});

test('record-read: unstable_cache with a 5-minute revalidate around the display read; server-only', () => {
  const src = read('lib/record-read.mjs');
  assert.match(src, /^import 'server-only';$/m);
  assert.match(src, /import \{ unstable_cache \} from 'next\/cache';/);
  assert.match(src, /export const TRACK_RECORD_REVALIDATE_S = 300;/);
  assert.match(src, /\{ revalidate: TRACK_RECORD_REVALIDATE_S, tags: \[TRACK_RECORD_TAG\] \}/);
  assert.match(src, /readTrackRecordData\(db\(\)\)/);
  assert.match(src, /cachedPage\(pageParam\(p\), kindParam\(kind\), statusParam\(status\)\)/); // clamped keys: no cache-key explosion
  assert.doesNotMatch(src, /readSignalLogs|edge_events|calibration_events/);
});

test('ErrorState: title, the ref, a retry link; no error-message prop', () => {
  const src = read('components/ui/ErrorState.tsx');
  // PR 5.8: the ref is optional (a client-side throw in an error boundary has no digest) and a client boundary passes
  // onRetry (a button that calls reset) instead of a link
  assert.match(src, /export function ErrorState\(\{ title, errorRef, retryHref, onRetry, hint \}: Props\)/);
  assert.match(src, /<button type="button" className="btn btn-neutral" onClick=\{onRetry\} data-field="error-retry">/);
  assert.match(src, /role="alert"/);
  assert.match(src, /<code className="num" data-field="error-ref">\s*\{errorRef\}\s*<\/code>/);
  assert.match(src, /<a className="btn btn-neutral" href=\{retryHref \?\? ''\} data-field="error-retry">\s*Try again\s*<\/a>/);
  const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*\*?[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /message|\berror\??\s*:|Error\b/); // no message / error prop, no Error object
});
