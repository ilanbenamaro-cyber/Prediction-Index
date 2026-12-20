// test/ui-primitives.test.js — PR 5.1 shell and primitives (components/ui), rendered hermetically with react-dom/server
// through scripts/dev/tsx-hooks.mjs. Checks the accessible names and texts each one promises:
//   KindBadge short form → the full word for screen readers (FE P2-1); LinkOut / Button external → "(opens in new tab)"
//   (FE P2-2); ConfidenceMeter → "Reliability: medium" words, neutral (R3); StateChip → icon decorative, words carry it;
//   SkipLink → #main (FE P2-7); NavLinks → ONE label set + icons on the bottom bar (VX P2-1); UserMenu → email + the
//   sign-out Server Action form at every width (VX P2-2); Num / AsOf → lib/fmt.mjs output, "—" for missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fmtUsd, fmtDateTime } from '../lib/fmt.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const ui = async (name) => import(`../components/ui/${name}.tsx`);
const render = (el) => renderToStaticMarkup(el);
/** visible text: drop elements hidden from sight (sr-only), then tags */
const visible = (html) => html.replace(/<span class="sr-only">[\s\S]*?<\/span>/g, '').replace(/<[^>]+>/g, '');
/** what a screen reader gets: drop aria-hidden subtrees, then tags */
const spoken = (html) => html.replace(/<span aria-hidden="true">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, '');

test('KindBadge: full word visible; the short form shows G/S but screen readers hear the word', async () => {
  const { KindBadge } = await ui('KindBadge');
  const g = render(h(KindBadge, { kind: 'guaranteed' }));
  assert.match(g, /class="kind-badge kind-badge-g"/);
  assert.equal(visible(g), 'Guaranteed');
  const s = render(h(KindBadge, { kind: 'statistical', short: true }));
  assert.match(s, /class="kind-badge kind-badge-s"/);
  assert.equal(visible(s), 'S');
  assert.equal(spoken(s), 'Statistical');
  assert.match(s, /<span aria-hidden="true">S<\/span><span class="sr-only">Statistical<\/span>/);
});

test('LinkOut: new tab with noopener, decorative ↗, "(opens in new tab)" for screen readers; icon-only needs a label', async () => {
  const { LinkOut, NEW_TAB_TEXT } = await ui('LinkOut');
  assert.equal(NEW_TAB_TEXT, '(opens in new tab)');
  const a = render(h(LinkOut, { href: 'https://polymarket.com/x' }, 'Open on Polymarket'));
  assert.match(a, /target="_blank" rel="noopener noreferrer"/);
  assert.match(a, /<span class="link-out-arrow" aria-hidden="true"> ↗<\/span>/);
  assert.equal(spoken(a.replace(/<span class="link-out-arrow" aria-hidden="true">[^<]*<\/span>/, '')), 'Open on Polymarket (opens in new tab)');
  const icon = render(h(LinkOut, { href: 'https://polymarket.com/x', label: 'Trade on Polymarket' }));
  assert.match(icon, /aria-label="Trade on Polymarket \(opens in new tab\)"/);
  assert.doesNotMatch(icon, /sr-only/, 'the label is the name; no duplicate text');
});

test('ConfidenceMeter: neutral ●●○ segments plus words; compact keeps the words for screen readers; unknown says so', async () => {
  const { ConfidenceMeter, confidenceText } = await ui('ConfidenceMeter');
  const m = render(h(ConfidenceMeter, { dimension: 'Reliability', tier: 'medium' }));
  assert.match(m, /<span class="conf-meter-text">Reliability: medium<\/span>/);
  assert.equal((m.match(/class="is-on"/g) ?? []).length, 2, 'medium = 2 of 3');
  assert.match(m, /class="conf-meter-segs" aria-hidden="true"/);
  assert.doesNotMatch(m, /tone-|conf-high|conf-med|conf-low|kind-badge/, 'never a kind colour');
  assert.equal((render(h(ConfidenceMeter, { dimension: 'Liquidity', tier: 'high' })).match(/class="is-on"/g) ?? []).length, 3);
  assert.equal((render(h(ConfidenceMeter, { dimension: 'Liquidity', tier: 'low' })).match(/class="is-on"/g) ?? []).length, 1);
  const c = render(h(ConfidenceMeter, { dimension: 'Reliability', tier: 'high', compact: true }));
  assert.match(c, /<span class="sr-only">Reliability: high<\/span>/);
  const none = render(h(ConfidenceMeter, { dimension: 'Liquidity', tier: null }));
  assert.match(none, /Liquidity: not rated/);
  assert.doesNotMatch(none, /is-on/);
  assert.equal(confidenceText('Reliability', 'bogus'), 'Reliability: not rated');
});

test('StateChip: neutral pill, decorative icon, the words carry the state; LifecycleChip covers the three states', async () => {
  const { StateChip, LifecycleChip, STATE_ICONS } = await ui('StateChip');
  const c = render(h(StateChip, { icon: 'stale', field: 'x' }, 'Stale quote'));
  assert.match(
    c,
    /^<span class="state-chip" data-field="x" data-state="stale"><span class="state-chip-icon" aria-hidden="true">◷<\/span><span class="state-chip-text">Stale quote<\/span><\/span>$/,
  );
  assert.equal(spoken(c.replace(/<span class="state-chip-icon" aria-hidden="true">[^<]*<\/span>/, '')), 'Stale quote');
  for (const k of ['stale', 'missing', 'untradable', 'flicker', 'hurdle', 'fee', 'risk', 'dust']) assert.ok(STATE_ICONS[k], k);
  assert.match(render(h(LifecycleChip, { state: 'OPEN' })), />Open</);
  assert.match(render(h(LifecycleChip, { state: 'CLOSED_PENDING' })), />Closed, pending</);
  assert.match(render(h(LifecycleChip, { state: 'RESOLVED' })), />Resolved</);
  assert.match(render(h(LifecycleChip, { state: 'OPEN', nearSettlement: true })), />Near settlement</);
  assert.equal(render(h(LifecycleChip, { state: 'WEIRD' })), '');
});

test('Button: five variants; an external link says it opens a new tab; a plain button has a type', async () => {
  const { Button, buttonClass } = await ui('Button');
  assert.equal(buttonClass('primary-g'), 'btn btn-g');
  assert.equal(buttonClass('primary-s'), 'btn btn-s');
  assert.equal(buttonClass('neutral'), 'btn btn-neutral');
  assert.equal(buttonClass('quiet', true), 'btn btn-quiet btn-block');
  assert.equal(buttonClass('danger'), 'btn btn-danger');
  assert.match(render(h(Button, { variant: 'danger' }, 'Remove')), /^<button class="btn btn-danger" type="button">Remove<\/button>$/);
  const ext = render(h(Button, { variant: 'primary-g', href: 'https://polymarket.com', external: true }, 'Trade'));
  assert.match(ext, /target="_blank" rel="noopener noreferrer"/);
  assert.match(ext, /<span class="sr-only"> \(opens in new tab\)<\/span>/);
});

test('SkipLink: the first focusable element jumps to #main', async () => {
  const { SkipLink, MAIN_ID } = await ui('SkipLink');
  assert.equal(MAIN_ID, 'main');
  assert.equal(render(h(SkipLink)), '<a class="skip-link" href="#main" data-field="skip-link">Skip to content</a>');
});

test('NavLinks: ONE label set in both bars; the bottom bar adds decorative 20px icons; distinct landmark names', async () => {
  const { NavLinks, NAV } = await ui('NavLinks');
  assert.deepEqual(
    NAV.map((n) => n.label),
    ['Opportunities', 'Markets', 'Watchlist', 'Record', 'Method'],
  );
  const top = render(h(NavLinks, { variant: 'top' }));
  const bottom = render(h(NavLinks, { variant: 'bottom' }));
  const labels = (html) => [...html.matchAll(/<span class="nav-label">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(labels(top), labels(bottom), 'same words in both bars (VX P2-1)');
  assert.doesNotMatch(top, /<svg/);
  assert.equal((bottom.match(/<svg class="nav-icon" width="20" height="20"[^>]*aria-hidden="true"/g) ?? []).length, 5);
  assert.match(top, /aria-label="Primary"/);
  assert.match(bottom, /class="bottombar" aria-label="Primary \(bottom\)"/);
  assert.match(top, /href="\/" class="is-active" aria-current="page"/, 'the stub pathname "/" marks Opportunities');
});

test('UserMenu + TopBar: a disclosure with the email and the sign-out Server Action form (no JS needed, works at 375)', async () => {
  const { UserMenu } = await ui('UserMenu');
  const m = render(h(UserMenu, { email: 'trader@example.test' }));
  assert.match(
    m,
    /^<details class="user-menu" data-field="user-menu"><summary class="user-menu-btn"><span class="user-menu-avatar" data-initial="T" aria-hidden="true"><\/span><span class="sr-only">Account menu, signed in as <\/span><span class="user-menu-email">trader@example.test<\/span>/,
  );
  assert.doesNotMatch(m, /<summary[^>]*aria-label=/, 'the visible email is part of the name (WCAG 2.5.3, PR 5.9)');
  assert.match(m, /data-field="user-email">trader@example.test</);
  assert.match(m, /<form[^>]*class="user-menu-form"/);
  assert.match(m, /<button class="btn btn-neutral btn-block" type="submit" data-field="sign-out">Sign out<\/button>/);
  const { TopBar } = await ui('TopBar');
  const t = render(h(TopBar, { userEmail: 'trader@example.test' }));
  assert.ok(
    t.indexOf('data-field="nav-top"') < t.indexOf('cmdbar-search') && t.indexOf('cmdbar-search') < t.indexOf('data-field="user-menu"'),
    'brand → nav → search → user',
  );
  const { BottomBar } = await ui('BottomBar');
  assert.match(render(h(BottomBar)), /data-field="nav-bottom"/);
});

test('PageHeader, Card, StatTile, EmptyState, Skeleton, Tooltip, Tabs, FilterChips: structure and names', async () => {
  const { PageHeader } = await ui('PageHeader');
  const ph = render(h(PageHeader, { title: 'Track record', sub: 'Scored signals', actions: h('a', { href: '/x' }, 'CSV') }));
  assert.match(ph, /<h1 class="page-title">Track record<\/h1><p class="page-sub">Scored signals<\/p>/);
  assert.match(ph, /class="page-header-actions"/);
  const { Card } = await ui('Card');
  assert.match(render(h(Card, null, 'x')), /^<div class="card">x<\/div>$/);
  assert.match(render(h(Card, { kind: 'guaranteed', as: 'section', label: 'G' }, 'x')), /^<section class="card card-g" aria-label="G">/);
  const { StatTile } = await ui('StatTile');
  assert.match(render(h(StatTile, { label: 'Scored', value: '42' })), /<div class="stat-tile-label">Scored<\/div><div class="stat-tile-value num">42<\/div>/);
  const { EmptyState } = await ui('EmptyState');
  assert.match(render(h(EmptyState, { title: 'Nothing yet' }, 'Why')), /<p class="empty-state-title">Nothing yet<\/p><p class="empty-state-body">Why<\/p>/);
  const { Skeleton } = await ui('Skeleton');
  const sk = render(h(Skeleton, { label: 'Loading opportunities', lines: 3 }));
  assert.match(sk, /role="status"/);
  assert.match(sk, /<span class="sr-only">Loading opportunities<\/span>/);
  assert.equal((sk.match(/class="skeleton-bar" aria-hidden="true"/g) ?? []).length, 3);
  const { Tooltip } = await ui('Tooltip');
  const tt = render(h(Tooltip, { tip: 'Midpoint of bid and ask' }, 'CLOB midpoint'));
  const id = tt.match(/aria-describedby="([^"]+)"/)[1];
  assert.match(tt, new RegExp(`role="tooltip" id="${id}">Midpoint of bid and ask<`), 'the tip describes its focusable trigger');
  assert.match(tt, /class="tooltip-trigger" tabindex="0"/);
  const { Tabs } = await ui('Tabs');
  const tabs = render(
    h(Tabs, {
      label: 'Range',
      tabs: [
        { label: '1W', href: '?r=1w', current: false },
        { label: '1M', href: '?r=1m', current: true },
      ],
    }),
  );
  assert.match(tabs, /<nav class="tabs" aria-label="Range"/);
  assert.match(tabs, /class="tab is-current" aria-current="page">1M</);
  const { FilterChips } = await ui('FilterChips');
  const fc = render(h(FilterChips, { label: 'Filters', groups: [[{ label: 'All', href: '/', on: true }], [{ label: '≥ $5', href: '/?min=5', on: false }]] }));
  assert.match(fc, /<nav class="filter-chips" aria-label="Filters"/);
  assert.match(fc, /class="chip is-on" aria-current="true">All</);
  assert.match(fc, /class="chip-sep" aria-hidden="true"/);
});

test('ErrorState: role=alert, the reference, a retry link; never the raw error', async () => {
  const { ErrorState } = await ui('ErrorState');
  const e = render(h(ErrorState, { title: 'Opportunities unavailable', errorRef: 'a1b2c3d4', retryHref: '/' }));
  assert.match(e, /role="alert" data-field="error-state"/);
  assert.match(e, /<code class="num" data-field="error-ref">a1b2c3d4<\/code>/);
  assert.match(e, /<a class="btn btn-neutral" href="\/" data-field="error-retry">Try again<\/a>/);
});

test('Num and AsOf: through lib/fmt.mjs; missing input is "—", never 0 or NaN', async () => {
  const { Num } = await ui('Num');
  assert.equal(render(h(Num, { value: 1234.5, format: 'usd' })), `<span class="num">${fmtUsd(1234.5)}</span>`);
  assert.equal(render(h(Num, { value: null, format: 'usd' })), '<span class="num">—</span>');
  assert.equal(render(h(Num, { value: undefined })), '<span class="num">—</span>');
  assert.doesNotMatch(render(h(Num, { value: Number.NaN, format: 'pct' })), /NaN/);
  const { AsOf } = await ui('AsOf');
  const at = '2026-12-17T14:47:09Z';
  assert.equal(
    render(h(AsOf, { at })),
    `<span class="as-of" data-field="as-of">as of <time dateTime="2026-12-17T14:47:09.000Z">${fmtDateTime(at)}</time></span>`,
  );
  assert.equal(render(h(AsOf, { at: null })), '<span class="as-of" data-field="as-of">as of —</span>');
});

test('SrOnly: visually hidden text, present in the markup', async () => {
  const { SrOnly } = await ui('SrOnly');
  assert.equal(render(h(SrOnly, null, 'hello')), '<span class="sr-only">hello</span>');
});
