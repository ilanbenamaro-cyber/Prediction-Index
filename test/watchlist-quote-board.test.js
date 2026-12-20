// test/watchlist-quote-board.test.js — the rail as a quote board (PR 5.5, VX P1-10, FE P2-6), rendered hermetically
// from the gallery fixtures: every percentage in the rail sits beside what it is the chance of, changes are in pp with
// neutral arrows (never green/red), each row has a 7-day sparkline, the remove button is visible on touch, and the
// scan rows carry the quote fields (lib/market-scan.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { watchlistFixture } from './fixtures/gallery/index.mjs';
import { assembleScanRows } from '../lib/market-scan.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const { WatchlistRows } = await import('../components/zones/WatchlistRows.tsx');

const NOW = Date.parse('2026-12-17T20:00:00Z');
const html = renderToStaticMarkup(createElement(WatchlistRows, { rows: watchlistFixture(NOW) }));
const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ');

test('no unlabeled percentage anywhere in the rail', () => {
  // the only place a % may appear is a quote whose lead label is non-empty; aria-label summaries name their series
  const quotes = [...html.matchAll(/<span class="wl-quote" data-field="quote"><span class="wl-lead" data-field="lead">([^<]*)<\/span>/g)];
  assert.equal(quotes.length, 4, 'one quote per row');
  for (const [, lead] of quotes) assert.ok(lead.trim().length > 0, 'every quote has a lead label');
  const stripped = html
    .replace(/<span class="wl-quote" data-field="quote">.*?<\/span><\/span>/g, '')
    .replace(/aria-label="Chance \([^)]+\), 7 days[^"]*"/g, '');
  assert.doesNotMatch(text(stripped), /\d\s*%/, 'a percentage outside a labelled quote');
});

test('quote board line: leading outcome, value, 24h change in pp with a neutral arrow, sparkline', () => {
  assert.match(html, /data-field="lead">2 \(50 bps\)<\/span> <span class="wl-median num" data-field="median">41%<\/span>/);
  assert.match(text(html), /▲ \+0\.4 pp\s+24h/);
  assert.match(text(html), /▼ −\$0\.02T\s+24h/);
  assert.equal((html.match(/data-chart="sparkline"/g) ?? []).length, 4, 'a sparkline (or its collecting word) per row');
  assert.match(html, /data-status="ok"/);
  assert.match(html, /data-status="collecting"/, 'one day of history → "collecting", never a line');
  assert.doesNotMatch(html, /data-field="delta"/, 'the old unlabelled delta is gone');
});

test('changes are neutral: no kind or loss colour on the change, arrows carry the direction', () => {
  assert.doesNotMatch(html, /wl-change[^"]*(?:tone-|is-up|is-down|pos|neg)/);
  const rule = css.match(/\.wl-change \{[^}]*\}/)?.[0] ?? '';
  assert.match(rule, /color: var\(--text-2\)/);
  assert.doesNotMatch(css, /\.wl-change[^{]*\{[^}]*var\(--(g|s|neg)\)/);
});

test('remove button is visible on touch screens, with a 44px target (FE P2-6)', () => {
  const touch = css.match(/@media \(hover: none\), \(pointer: coarse\) \{[^}]*\.wl-remove \{([^}]*)\}/)?.[1] ?? '';
  assert.match(touch, /opacity: 1/);
  assert.match(touch, /width: var\(--target-coarse\)/);
  assert.match(touch, /height: var\(--target-coarse\)/);
});

test('scan rows carry the quote fields and fill a title blank from the record', () => {
  const rec = {
    asset: { title: 'Will Noble launch a token by ___?' },
    snapshot: {
      derived: {
        kind: 'deadline_cdf',
        legs: [
          { id: 'a', label: 'December 31, 2026', deadline: '2026-12-31', adjusted_probability: 0.05 },
          { id: 'b', label: 'June 30, 2027', deadline: '2027-06-30', adjusted_probability: 0.07 },
        ],
      },
    },
  };
  const hist = [
    { market_id: 'n', snapshot_date: '2026-12-15', snapshot_hour: 18, source: 'cron', kind: 'deadline_cdf', dominant_prob: 0.06 },
    { market_id: 'n', snapshot_date: '2026-12-16', snapshot_hour: 18, source: 'cron', kind: 'deadline_cdf', dominant_prob: 0.07 },
  ];
  const [row] = assembleScanRows(
    [{ scope: 'personal', market_id: 'n', created_at: '2026-12-01' }],
    [{ id: 'n', title: 'n', kind: 'deadline_cdf' }],
    [{ market_id: 'n', implied_median: null, record: rec }],
    hist,
  );
  assert.equal(row.title, 'Will Noble launch a token by Dec 31, 2026 – Jun 30, 2027?');
  assert.equal(row.lead_label, 'by Jun 30, 2027');
  assert.equal(row.median_display, '7%');
  assert.equal(row.change_text, '▲ +1.0 pp');
  assert.equal(row.spark.points.length, 2);
  assert.equal(row.history_error, false);
  const [err] = assembleScanRows([{ scope: 'personal', market_id: 'n' }], [], [], [], { historyError: true });
  assert.equal(err.history_error, true, 'a failed history read is said, not shown as "collecting"');
});

test('FE P2-5: the scope toggle and select reach the target floor (28 px, 44 px coarse); chart range chips sit 4 px apart', () => {
  const rule = (sel) => css.match(new RegExp(`\\n${sel.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';
  for (const sel of ['.wl-toggle-btn', '.wl-toggle-select']) assert.match(rule(sel), /min-height: var\(--target-min\)/, sel);
  assert.match(rule('.ck-ranges'), /gap: var\(--target-gap\)/);
  assert.match(css, /--target-min: 28px;/);
  assert.match(css, /--target-gap: 4px;/);
  assert.match(css, /@media \(pointer: coarse\) \{\s*:root \{ --target-min: var\(--target-coarse\); \}/);
  // the org view renders the select (two orgs) and the admin panel from server-read data
  const orgs = [
    { id: 'o1', name: 'Desk' },
    { id: 'o2', name: 'Research' },
  ];
  const membership = { pending: true, fallback: { kind: 'not-admin' }, panels: { o1: { kind: 'ready', joinCode: null, pending: [] } } };
  const org = renderToStaticMarkup(createElement(WatchlistRows, { rows: watchlistFixture(NOW), orgs, membership, initialOrgId: 'o1' }));
  assert.match(org, /class="wl-toggle-select is-active"/);
  assert.match(org, /data-field="pending-notice"/);
  assert.match(org, /data-field="pending-panel"/);
  assert.doesNotMatch(html, /data-field="pending-(notice|panel)"/, 'personal view, no membership: neither shows');
});
