// test/alerts-migration-ui.test.js — Alerts v1 (plan 6.2), hermetic:
//   1. migration 0033 lint: RLS on, per-user policies for every granted operation, client privileges revoked then
//      granted exactly (lib/verify-grants-checks.mjs EXPECTED), service_role explicit, the dedupe key, the payload
//      check, the down file, the ledger probe; nothing granted to anon;
//   2. the wiring: the three crons call the alert runners and never let them change the status; the page reads with
//      the session client (never the service role); the actions verify the user live;
//   3. the UI: inbox, rule editor and bell render from fixtures (scripts/dev/tsx-hooks.mjs + react-dom/server).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EXPECTED } from '../lib/verify-grants-checks.mjs';
import { PROBES } from '../lib/migration-ledger.mjs';
import { inboxRows, ruleRows, pageNotice } from '../lib/alerts-format.mjs';
import { ALERT_ROWS, RULE_ROWS } from './fixtures/gallery/alerts.mjs';

register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = (p) => read(p).replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();
const UP = sql('supabase/migrations/0033_alerts.sql');
const DOWN = sql('supabase/migrations/0033_alerts_down.sql');
const OWN = 'user_id = (select auth.uid())';

// ── 1. migration ────────────────────────────────────────────────────────────
test('0033 tables: per-user rows, the rule kinds, params bounded, the outbox payload check and dedupe key', () => {
  assert.match(
    UP,
    /create table if not exists public\.alert_rules \( id uuid primary key default gen_random_uuid\(\), user_id uuid not null references public\.profiles\(id\) on delete cascade,/,
  );
  assert.match(UP, /kind text not null check \(kind in \('edge', 'signal', 'order_break', 'move', 'scored'\)\)/);
  assert.match(UP, /params jsonb not null default '\{\}'::jsonb check \(jsonb_typeof\(params\) = 'object' and octet_length\(params::text\) <= 2000\)/);
  assert.match(
    UP,
    /create table if not exists public\.alert_outbox \( id uuid primary key default gen_random_uuid\(\), user_id uuid not null references public\.profiles\(id\) on delete cascade, rule_id uuid references public\.alert_rules\(id\) on delete set null,/,
  );
  assert.match(
    UP,
    /payload jsonb not null check \(jsonb_typeof\(payload\) = 'object' and payload \? 'asof' and payload \? 'bookssha256' and payload \? 'link'\)/,
  );
  assert.match(UP, /unique \(rule_id, dedupe_key\)/);
  assert.match(
    UP,
    /create index if not exists alert_outbox_unread_idx on public\.alert_outbox \(user_id\) where read_at is null;/,
    'the bell count is an index-only head count',
  );
  assert.doesNotMatch(UP, /bigserial|generated .* as identity/, 'uuid keys: no sequence to grant');
});

test('0033 RLS: enabled on both; one own-rows policy per granted operation; no definer functions', () => {
  for (const t of ['alert_rules', 'alert_outbox']) assert.match(UP, new RegExp(`alter table public\\.${t} enable row level security;`));
  const pol = (name, t, op, clause) => assert.ok(UP.includes(`create policy ${name} on public.${t} for ${op} to authenticated ${clause};`), `${name}`);
  pol('alert_rules_select_own', 'alert_rules', 'select', `using ( ${OWN} )`);
  pol('alert_rules_insert_own', 'alert_rules', 'insert', `with check ( ${OWN} )`);
  pol('alert_rules_update_own', 'alert_rules', 'update', `using ( ${OWN} ) with check ( ${OWN} )`);
  pol('alert_rules_delete_own', 'alert_rules', 'delete', `using ( ${OWN} )`);
  pol('alert_outbox_select_own', 'alert_outbox', 'select', `using ( ${OWN} )`);
  pol('alert_outbox_update_own', 'alert_outbox', 'update', `using ( ${OWN} ) with check ( ${OWN} )`);
  assert.equal((UP.match(/create policy/g) ?? []).length, 6, 'no insert/delete policy on the outbox (clients cannot write it)');
  assert.doesNotMatch(UP, /security definer|create (or replace )?function/);
});

test('0033 grants: revoke all from public, anon, authenticated; authenticated = EXPECTED exactly; service_role explicit; anon nothing', () => {
  assert.match(UP, /revoke all on public\.alert_rules, public\.alert_outbox from public, anon, authenticated;/);
  assert.match(UP, /grant select, insert, delete on public\.alert_rules to authenticated;/);
  assert.match(UP, /grant update \(enabled, params\) on public\.alert_rules to authenticated;/);
  assert.match(UP, /grant select on public\.alert_outbox to authenticated;/);
  assert.match(UP, /grant update \(read_at\) on public\.alert_outbox to authenticated;/);
  assert.match(UP, /grant select, insert, update, delete on public\.alert_rules to service_role;/);
  assert.match(UP, /grant select, insert, update, delete on public\.alert_outbox to service_role;/);
  assert.doesNotMatch(UP, /grant [^;]* to [^;]*\banon\b/);
  assert.doesNotMatch(UP, /grant (insert|delete|update)[^(;]* on public\.alert_outbox to authenticated/, 'clients never write alerts');
  assert.deepEqual(EXPECTED.alert_rules, { authenticated: ['SELECT', 'INSERT', 'DELETE', 'UPDATE(enabled)', 'UPDATE(params)'] });
  assert.deepEqual(EXPECTED.alert_outbox, { authenticated: ['SELECT', 'UPDATE(read_at)'] });
});

test('0033 ledger + down: probe on alert_outbox; down drops outbox then rules, reloads, deletes the ledger row last', () => {
  assert.deepEqual(PROBES['0033'], { kind: 'table', table: 'alert_outbox' });
  assert.match(
    UP.trim(),
    /notify pgrst, 'reload schema'; insert into public\.schema_migrations \(version, name, checksum\) values \('0033', '0033_alerts', '[0-9a-f]{64}'\) on conflict \(version\) do nothing;$/,
  );
  assert.match(
    DOWN.trim(),
    /^drop table if exists public\.alert_outbox; drop table if exists public\.alert_rules; notify pgrst, 'reload schema'; delete from public\.schema_migrations where version = '0033';$/,
  );
});

// ── 2. wiring ───────────────────────────────────────────────────────────────
test('crons: scan, score and snapshot run their alert step after the work, never changing the status', () => {
  const scan = read('app/api/scan/route.ts');
  assert.match(scan, /alerts: \(ctx: Parameters<typeof runScanAlerts>\[1\]\) => runScanAlerts\(alertDeps\(\), ctx\)/);
  const score = read('app/api/score/route.ts');
  assert.match(score, /onScored: \(rows: typeof scored\) => scored\.push\(\.\.\.rows\)/);
  assert.match(
    score,
    /\(summary as Record<string, unknown>\)\.alerts = await runScoreAlerts\(alertDeps\(\), \{ scores: scored, nowMs: Date\.now\(\) \}\);\n\s+const status = httpStatusForScore\(summary\);/,
  );
  const snap = read('app/api/snapshot/route.ts');
  assert.match(snap, /: await runSnapshotAlerts\(alertDeps\(\), \{ runStartedAt: startedAt, nowMs: Date\.now\(\) \}\);/);
  // httpStatusForRun / ForScore read only status and errors, never `alerts`
  const st = read('lib/cron-route-status.mjs');
  assert.doesNotMatch(st, /alerts/);
  const wire = read('lib/alerts/wire.mjs');
  assert.match(wire, /enabled: flags\.alerts, channels: alertChannels\(\), siteUrl: siteUrl\(\)/);
});

test('page and actions: the session client (RLS) only, live getUser() before every write, no raw error text', () => {
  for (const f of ['app/(app)/alerts/page.tsx', 'app/(app)/alerts/actions.ts', 'components/alerts/AlertBellLive.tsx', 'lib/alerts/inbox.mjs']) {
    const src = read(f);
    assert.doesNotMatch(src, /serviceClient|service\.mjs|SERVICE_ROLE|alerts\/store/, `${f}: never the service role`);
  }
  const actions = read('app/(app)/alerts/actions.ts');
  assert.match(actions, /^'use server';/);
  assert.match(actions, /const \{ data, error \} = await sb\.auth\.getUser\(\);\n\s+if \(error \|\| !data\?\.user\) \{/);
  assert.doesNotMatch(actions, /\.message\b/, 'error text never reaches the URL');
  assert.match(read('middleware.ts'), /isCronExempt|cronExempt|CRON/i, 'middleware still gates (the page is not exempt)');
  assert.doesNotMatch(read('lib/cron-route-status.mjs'), /\/alerts/, '/alerts is behind the session gate');
});

// ── 3. UI ───────────────────────────────────────────────────────────────────
const { AlertsView } = await import('../components/alerts/AlertsView.tsx');
const { AlertBell } = await import('../components/ui/AlertBell.tsx');
const html = (el) => renderToStaticMarkup(el);
const OFF = { email: false, telegram: false };
const model = (channels = OFF) => ({
  status: 'ok',
  rows: inboxRows([...ALERT_ROWS]),
  unread: ALERT_ROWS.filter((a) => a.read_at == null).length,
  rules: ruleRows([...RULE_ROWS], channels),
  channels,
});

test('inbox: unread first-class (marked, mark-read form), proof line on every alert, links stay on site', () => {
  const out = html(createElement(AlertsView, { model: model(), notice: pageNotice({ done: 'read' }) }));
  assert.equal((out.match(/data-field="alert-row"/g) ?? []).length, 5);
  assert.equal((out.match(/data-unread="true"/g) ?? []).length, 3);
  assert.equal((out.match(/data-field="alert-mark-read"/g) ?? []).length, 3, 'mark read only on unread rows');
  assert.equal((out.match(/data-field="alert-proof"/g) ?? []).length, 5);
  assert.match(out, /<time dateTime="2026-12-19T14:47:02.000Z">Dec 19, 14:47 UTC<\/time>/);
  assert.match(out, /books <code>012345…cdef<\/code>|books <code>[0-9a-f]{6}…[0-9a-f]{4}<\/code>/);
  assert.match(out, /resolution <code>/, 'a scored alert shows its resolution hash');
  assert.match(out, /href="\/edge\/e1"/);
  assert.match(out, /data-field="alerts-mark-all"/);
  assert.match(out, /3 unread/);
  assert.match(out, /role="status" data-field="alerts-notice">Marked as read\./);
  for (const bad of ['NaN', 'undefined', '[object Object]', 'Infinity']) assert.ok(!out.includes(bad), bad);
});

test('rule editor: every rule with edit / pause-resume / delete forms; one add form per kind; delivery only with keys', () => {
  const out = html(createElement(AlertsView, { model: model(), notice: null }));
  assert.equal((out.match(/data-field="rule-row"/g) ?? []).length, 5);
  assert.match(out, /data-field="rule-paused"/, 'the paused rule says so (neutral chip)');
  assert.equal((out.match(/data-field="rule-toggle">Resume</g) ?? []).length, 1);
  assert.equal((out.match(/data-field="rule-delete"/g) ?? []).length, 5);
  for (const k of ['edge', 'signal', 'order_break', 'move', 'scored']) assert.match(out, new RegExp(`data-field="rule-add-${k}"`));
  assert.match(out, /<input type="hidden" name="kind" value="move"\/>/);
  assert.match(out, /type="number" inputMode="decimal" min="0" max="100000" step="0.1"[^>]*name="minAnnualPct"/);
  assert.match(out, /Guaranteed edges of \$5\.00 net or more, at 4%\/yr or more/);
  assert.doesNotMatch(out, /name="email"|name="telegramChatId"/, 'no inert delivery controls without keys');
  assert.match(out, /data-field="alerts-delivery-note">Alerts arrive in your inbox here and on the bell/);
  const on = html(createElement(AlertsView, { model: model({ email: true, telegram: true }), notice: pageNotice({ e: 'bad_params' }) }));
  assert.match(on, /name="email"/);
  assert.match(on, /name="telegramChatId"/);
  assert.match(on, /In-app and email/);
  assert.match(on, /role="alert" data-field="alerts-notice">A number is out of range/);
  // labels are tied to their inputs
  for (const m of on.matchAll(/<label for="([^"]+)">/g)) assert.ok(on.includes(`id="${m[1]}"`), `label for ${m[1]}`);
});

test('empty and not-set-up states say what to do', () => {
  const empty = html(createElement(AlertsView, { model: { status: 'ok', rows: [], unread: 0, rules: [], channels: OFF }, notice: null }));
  assert.match(empty, /data-field="alerts-empty"/);
  assert.match(empty, /Add a rule and the next scan that matches it lands here/);
  assert.doesNotMatch(empty, /data-field="alerts-mark-all"/);
  const none = html(createElement(AlertsView, { model: { status: 'no_table' }, notice: null }));
  assert.match(none, /data-field="alerts-not-set-up"/);
  assert.doesNotMatch(none, /<form/);
});

test('bell: a link to /alerts; the number only when known and positive; accessible name carries the count', () => {
  const b = (count) => html(createElement(AlertBell, { count }));
  assert.match(b(3), /<a href="\/alerts" class="alert-bell" data-field="alert-bell" aria-label="Alerts, 3 unread">/);
  assert.match(b(3), /data-field="alert-bell-count" aria-hidden="true">3<\/span>/);
  assert.match(b(140), />99\+<\/span>/);
  assert.doesNotMatch(b(0), /alert-bell-count/);
  assert.doesNotMatch(b(null), /alert-bell-count/);
  assert.match(b(null), /aria-label="Alerts"/);
  // the layout streams the live count behind a count-less fallback
  const layout = read('app/(app)/layout.tsx');
  assert.match(layout, /<Suspense fallback=\{<AlertBell count=\{null\} \/>\}>\s*<AlertBellLive \/>\s*<\/Suspense>/);
});
