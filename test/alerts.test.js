// test/alerts.test.js — Alerts v1 (plan 6.2), hermetic: rule params, THE predicate (never stale / absent / untradable),
// matching, dedupe, the runners (missing tables = off, failures never throw), the email / Telegram adapters (dormant
// without keys, re-check on send), and the scan / score integrations through fakes. No network, no env, no DB.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRuleParams,
  usableRule,
  alertable,
  scanCandidates,
  scanRows,
  scoreRows,
  moveRows,
  edgeClears,
  isoOf,
  RULE_KINDS,
  KINDS_OF_SOURCE,
} from '../lib/alerts/rules.mjs';
import { runScanAlerts, runScoreAlerts, runSnapshotAlerts } from '../lib/alerts/run.mjs';
import { deliverAlerts, sendEmail, sendTelegram, RESEND_URL } from '../lib/alerts/deliver.mjs';
import { AlertsTablesMissing, insertOutbox, readEnabledRules, readCurrentRow } from '../lib/alerts/store.mjs';
import { alertChannels, readFlags, FLAG_DEFAULTS } from '../lib/flags.mjs';
import { alertHeadline, alertMessage, ruleSummary, pageNotice, inboxRows, bellLabel, bellCount } from '../lib/alerts-format.mjs';
import { runScan } from '../lib/scan-run.mjs';
import { runScore, insertedScores } from '../lib/score-run.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const U1 = 'user-1',
  U2 = 'user-2';
const rule = (id, kind, params = {}, userId = U1, enabled = true) => ({ id, user_id: userId, kind, params, enabled });
const edge = (o = {}) => ({
  id: 'e1',
  family: 'threshold',
  eventId: 'ev1',
  eventSlug: 'ladder-1',
  eventTitle: 'Ladder one',
  legs: [{ marketId: 'm1' }, { marketId: 'm2' }],
  net: 13,
  annualized: 0.25,
  shares: 100,
  perShareCost: 0.87,
  tradable: true,
  reason: null,
  booksSha256: 'b'.repeat(64),
  computedAt: iso(NOW),
  ...o,
});
const signal = (o = {}) => ({
  id: 's1',
  kind: 'calibration',
  marketId: '777',
  question: 'Will X?',
  side: 'NO',
  evPerShare: 0.05,
  shares: 100,
  ask: 0.9,
  tradable: true,
  booksSha256: 'c'.repeat(64),
  computedAt: iso(NOW),
  ...o,
});

// ── params ──────────────────────────────────────────────────────────────────
test('parseRuleParams: defaults, bounds, delivery fields; unknown kinds refused', () => {
  assert.deepEqual(parseRuleParams('edge', {}), { ok: true, params: { minNetUsd: 5, minAnnualPct: 4, email: false, telegramChatId: null } });
  assert.deepEqual(parseRuleParams('edge', { minNetUsd: '12.5', minAnnualPct: '0', email: 'on', telegramChatId: ' -1001234 ' }).params, {
    minNetUsd: 12.5,
    minAnnualPct: 0,
    email: true,
    telegramChatId: '-1001234',
  });
  assert.equal(parseRuleParams('edge', { minNetUsd: '0.5' }).ok, false, 'below the $1 dust floor');
  assert.equal(parseRuleParams('move', { minPp: '101' }).ok, false);
  assert.equal(parseRuleParams('move', { minPp: 'abc' }).ok, false);
  assert.equal(parseRuleParams('signal', { telegramChatId: '@me' }).ok, false);
  assert.deepEqual(parseRuleParams('scored', { junk: 1 }).params, { email: false, telegramChatId: null }, 'unknown keys dropped');
  assert.equal(parseRuleParams('nope', {}).ok, false);
  assert.equal(usableRule(rule('r', 'edge', {}, U1, false)), null, 'disabled');
  assert.equal(usableRule(rule('r', 'other', {})), null, 'unknown kind');
  assert.equal(usableRule(rule('r', 'edge', { minNetUsd: -1 })), null, 'bad stored params');
  assert.deepEqual(Object.values(KINDS_OF_SOURCE).flat().sort(), [...RULE_KINDS].sort(), 'every kind has exactly one evaluating cron');
});

// ── THE predicate ───────────────────────────────────────────────────────────
test('alertable: tradable AND fresh (<= 3 min) AND present; anything else never alerts', () => {
  assert.equal(alertable(edge(), { nowMs: NOW }), true);
  assert.equal(alertable(edge({ tradable: false }), { nowMs: NOW }), false, 'untradable');
  assert.equal(alertable(edge({ tradable: 'true' }), { nowMs: NOW }), false, 'only boolean true');
  assert.equal(alertable(edge({ computedAt: iso(NOW - 3 * 60_000) }), { nowMs: NOW }), true, 'exactly 3 min is fresh');
  assert.equal(alertable(edge({ computedAt: iso(NOW - 3 * 60_000 - 1) }), { nowMs: NOW }), false, 'stale');
  assert.equal(alertable(edge({ computedAt: 'garbage' }), { nowMs: NOW }), false, 'unparseable time');
  assert.equal(alertable(edge(), { nowMs: NOW, absentScans: 1 }), false, 'absent (close grace) never alerts');
  assert.equal(alertable(null, { nowMs: NOW }), false);
});

// ── matching ────────────────────────────────────────────────────────────────
test('scanCandidates: edge thresholds ($ and %/yr), signals by value, order breaks only on a watched deadline ladder', () => {
  const rules = [
    rule('r-edge', 'edge', { minNetUsd: 10, minAnnualPct: 20 }),
    rule('r-edge-high', 'edge', { minNetUsd: 50, minAnnualPct: 0 }),
    rule('r-sig', 'signal', { minEvUsd: 4 }, U2),
    rule('r-break', 'order_break', { minNetUsd: 1 }),
  ].map(usableRule);
  const edges = new Map([
    ['e1', edge()],
    ['e2', edge({ id: 'e2', annualized: 0.1 })], // below 20 %/yr
    ['e3', edge({ id: 'e3', annualized: null })], // unknown annualized fails a Y > 0 floor
    ['d1', edge({ id: 'd1', family: 'deadline', eventSlug: 'watched-ladder' })],
    ['d2', edge({ id: 'd2', family: 'deadline', eventSlug: 'other-ladder' })],
    ['stale', edge({ id: 'stale', computedAt: iso(NOW - 10 * 60_000) })],
    ['untr', edge({ id: 'untr', tradable: false, reason: 'fee_unknown' })],
  ]);
  const signals = new Map([
    ['s1', signal()],
    ['s2', signal({ id: 's2', evPerShare: 0.01 })],
  ]);
  const watchByUser = new Map([[U1, new Set(['watched-ladder'])]]);
  const got = scanCandidates({ rules, edges, signals, watchByUser, nowMs: NOW })
    .map((c) => `${c.rule.id}:${c.item.id}`)
    .sort();
  assert.deepEqual(got, ['r-break:d1', 'r-edge:d1', 'r-edge:d2', 'r-edge:e1', 'r-sig:s1'].sort());
  assert.equal(edgeClears(usableRule(rule('x', 'edge', { minNetUsd: 13, minAnnualPct: 25 })), edge()), true, 'exact thresholds clear');
});

test('scanRows: dedupe key = id + open episode (normalized ISO); payload carries asOf, books hash and link; no episode = skipped', () => {
  const r = usableRule(rule('r1', 'edge', { minNetUsd: 1, minAnnualPct: 0 }));
  const s = usableRule(rule('r2', 'signal', { minEvUsd: 1 }));
  const cands = [
    { rule: r, kind: 'edge', item: edge() },
    { rule: s, kind: 'calibration', item: signal() },
    { rule: r, kind: 'edge', item: edge({ id: 'gone' }) },
  ];
  const seen = { e1: '2026-12-01T11:58:00+00:00', s1: '2026-12-01T11:59:30.5Z' };
  const { rows, skipped } = scanRows(cands, (_k, id) => seen[id] ?? null);
  assert.equal(skipped, 1);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].dedupe_key, 'e1|open@2026-12-01T11:58:00.000Z');
  assert.equal(rows[0].signal_kind, 'edge');
  assert.equal(rows[0].payload.asOf, iso(NOW));
  assert.equal(rows[0].payload.booksSha256, 'b'.repeat(64));
  assert.equal(rows[0].payload.link, '/edge/e1');
  assert.equal(rows[1].dedupe_key, 's1|open@2026-12-01T11:59:30.500Z');
  assert.equal(rows[1].payload.link, '/calibration/777');
  assert.ok(Math.abs(rows[1].payload.evUsd - 5) < 1e-9);
  assert.equal(isoOf('2026-12-01T11:58:00+00:00'), isoOf('2026-12-01T11:58:00Z'), 'DB and JS timestamps key the same episode');
});

test('scoreRows: only qualified scored/void rows; key = signal + score id; payload links the track record', () => {
  const rules = [usableRule(rule('rs', 'scored', {}))];
  const rows = scoreRows({
    rules,
    nowIso: iso(NOW),
    scores: [
      { id: 11, kind: 'edge', signalId: 'a', basis: 'qualified', status: 'scored', pnl: 2.5, won: true, resolutionSha256: 'r'.repeat(64), title: 'T' },
      { id: 12, kind: 'calibration', signalId: 'b', basis: 'qualified', status: 'void', pnl: null, won: null },
      { id: 13, kind: 'edge', signalId: 'c', basis: 'anchor', status: 'scored', pnl: 1 }, // not counted
      { id: 14, kind: 'edge', signalId: 'd', basis: 'qualified', status: 'excluded' },
    ],
  });
  assert.deepEqual(
    rows.map((r) => r.dedupe_key),
    ['a|score@11', 'b|score@12'],
  );
  assert.equal(rows[0].payload.booksSha256, 'r'.repeat(64));
  assert.equal(rows[0].payload.link, '/track-record?kind=guaranteed');
  assert.equal(rows[1].payload.link, '/track-record?kind=statistical');
  assert.equal(rows[1].payload.pnl, null);
});

test("moveRows: fresh capture only, open market, comparable series, |Δ| >= N pp, the user's own watchlist", () => {
  const start = '2026-12-01T18:00:00Z';
  const cap = (o) => ({
    kind: 'binary',
    snapshot_date: '2026-12-01',
    snapshot_hour: 18,
    probability: 0.6,
    dominant_outcome: null,
    raw_sha256: 'h'.repeat(64),
    created_at: '2026-12-01T18:00:30Z',
    ...o,
  });
  const prev = cap({ snapshot_hour: 2, probability: 0.5, created_at: '2026-12-01T02:00:30Z' });
  const pairs = new Map([
    ['m-up', { cur: cap(), prev, open: true, title: 'Up' }],
    ['m-small', { cur: cap({ probability: 0.52 }), prev, open: true }],
    ['m-old', { cur: cap({ created_at: '2026-12-01T17:00:00Z' }), prev, open: true }], // not this run's capture
    ['m-closed', { cur: cap(), prev, open: false }],
    [
      'm-switch',
      {
        cur: cap({ kind: 'categorical', probability: null, dominant_prob: 0.8, dominant_outcome: 'B' }),
        prev: cap({ kind: 'categorical', probability: null, dominant_prob: 0.4, dominant_outcome: 'A', snapshot_hour: 2 }),
        open: true,
      },
    ],
    ['m-other', { cur: cap(), prev, open: true }],
  ]);
  const rules = [usableRule(rule('rm', 'move', { minPp: 5 }))];
  const watch = new Map([[U1, new Set(['m-up', 'm-small', 'm-old', 'm-closed', 'm-switch'])]]);
  const rows = moveRows({ rules, pairs, watchByUser: watch, runStartedAt: start });
  assert.deepEqual(
    rows.map((r) => r.signal_id),
    ['m-up'],
  );
  assert.equal(rows[0].dedupe_key, 'm-up|snap@2026-12-01T18');
  assert.equal(rows[0].payload.pp, 10);
  assert.equal(rows[0].payload.link, '/markets?m=m-up');
  assert.equal(rows[0].payload.booksSha256, 'h'.repeat(64));
});

// ── runner fakes ────────────────────────────────────────────────────────────
function fakeStore({
  rules = [],
  firstSeen = {},
  current = {},
  missing = false,
  watch = new Map(),
  pairs = new Map(),
  emails = new Map(),
  throwOn = null,
} = {}) {
  const outbox = new Map();
  const calls = { readFirstSeen: [], insert: 0, readCurrentRow: [], readEnabledRules: 0 };
  const boom = (name) => {
    if (throwOn === name) throw new Error(`${name} exploded`);
  };
  return {
    outbox,
    calls,
    async readEnabledRules(kinds) {
      calls.readEnabledRules++;
      if (missing) throw new AlertsTablesMissing('alert_rules');
      boom('readEnabledRules');
      return { rows: rules.filter((r) => r.enabled && kinds.includes(r.kind)), capped: false };
    },
    async readWatchByUser() {
      return watch;
    },
    async readFirstSeen(kind, ids) {
      calls.readFirstSeen.push([kind, ids]);
      return new Map(ids.filter((i) => firstSeen[i]).map((i) => [i, firstSeen[i]]));
    },
    async readCurrentRow(kind, id) {
      calls.readCurrentRow.push([kind, id]);
      return current[id] ?? null;
    },
    async insertOutbox(rows) {
      calls.insert++;
      boom('insertOutbox');
      const out = [];
      for (const r of rows) {
        const k = `${r.rule_id}|${r.dedupe_key}`;
        if (outbox.has(k)) continue;
        const row = { id: `o${outbox.size + 1}`, ...r };
        outbox.set(k, row);
        out.push(row);
      }
      return out;
    },
    async readEmails() {
      return emails;
    },
    async readMovePairs() {
      return pairs;
    },
  };
}
const logs = () => {
  const l = [];
  const f = (...a) => l.push(a.join(' '));
  f.lines = l;
  return f;
};

test('runScanAlerts: inserts once per episode; a re-run with the same episode inserts nothing (dedupe)', async () => {
  const store = fakeStore({ rules: [rule('r1', 'edge', { minNetUsd: 5, minAnnualPct: 4 })], firstSeen: { e1: '2026-12-01T11:59:59+00:00' } });
  const log = logs();
  const edges = new Map([['e1', edge()]]);
  const a = await runScanAlerts({ store, log }, { edges, nowMs: NOW });
  assert.deepEqual({ status: a.status, matched: a.matched, inserted: a.inserted }, { status: 'ok', matched: 1, inserted: 1 });
  assert.deepEqual(store.calls.readFirstSeen, [['edge', ['e1']]], 'opened this scan: first_seen_at read back after the write');
  // next scan: the id is now in prev with the DB's first_seen_at
  const edgePrev = new Map([['e1', { firstSeenAt: '2026-12-01T11:59:59+00:00' }]]);
  const b = await runScanAlerts({ store, log }, { edges, edgePrev, nowMs: NOW + 60_000 });
  assert.deepEqual({ matched: b.matched, inserted: b.inserted, duplicates: b.duplicates }, { matched: 1, inserted: 0, duplicates: 1 });
  assert.equal(store.calls.readFirstSeen.length, 1, 'carried ids use prev, no read');
  assert.equal(store.outbox.size, 1);
  // closed and reopened later = a new episode = a new alert
  const c = await runScanAlerts({ store, log }, { edges, edgePrev: new Map([['e1', { firstSeenAt: '2026-12-01T13:00:00Z' }]]), nowMs: NOW });
  assert.equal(c.inserted, 1);
  assert.equal(store.outbox.size, 2);
  assert.equal(b.delivery.status, 'dormant');
});

test('runScanAlerts: no rules = no further reads; disabled flag = nothing read', async () => {
  const store = fakeStore();
  const r = await runScanAlerts({ store, log: logs() }, { edges: new Map([['e1', edge()]]), nowMs: NOW });
  assert.deepEqual(r, { status: 'ok', rules: 0, matched: 0, inserted: 0 });
  assert.equal(store.calls.insert, 0);
  const off = await runScanAlerts({ store, log: logs(), enabled: false }, { edges: new Map(), nowMs: NOW });
  assert.deepEqual(off, { status: 'disabled' });
  assert.equal(store.calls.readEnabledRules, 1);
  assert.equal(readFlags({ FLAG_ALERTS: 'off' }).alerts, false);
  assert.equal(FLAG_DEFAULTS.alerts, true);
});

test('runners: missing tables = alerts off (loud log), any other failure = status failed; never throws', async () => {
  const log = logs();
  const off = await runScanAlerts({ store: fakeStore({ missing: true }), log }, { edges: new Map(), nowMs: NOW });
  assert.deepEqual(off, { status: 'off_no_table' });
  assert.ok(log.lines.some((l) => /ALERTS OFF \(scan\).*0033/.test(l)));
  const failed = await runScanAlerts(
    { store: fakeStore({ rules: [rule('r1', 'edge')], throwOn: 'insertOutbox' }), log },
    { edges: new Map([['e1', edge()]]), edgePrev: new Map([['e1', { firstSeenAt: iso(NOW) }]]), nowMs: NOW },
  );
  assert.deepEqual(failed, { status: 'failed' }, 'no error text in the summary (D38)');
  assert.ok(log.lines.some((l) => /ALERTS FAILED \(scan\) insertOutbox exploded/.test(l)));
  assert.deepEqual(await runScoreAlerts({ store: fakeStore({ missing: true }), log }, { scores: [{ id: 1 }], nowMs: NOW }), { status: 'off_no_table' });
  assert.deepEqual(await runSnapshotAlerts({ store: fakeStore({ missing: true }), log }, { runStartedAt: iso(NOW), nowMs: NOW }), { status: 'off_no_table' });
});

test('runScoreAlerts / runSnapshotAlerts write deduped rows', async () => {
  const store = fakeStore({ rules: [rule('rs', 'scored'), rule('rm', 'move', { minPp: 5 })] });
  const scores = [{ id: 5, kind: 'edge', signalId: 'a', basis: 'qualified', status: 'scored', pnl: 1, won: true }];
  assert.equal((await runScoreAlerts({ store, log: logs() }, { scores, nowMs: NOW })).inserted, 1);
  assert.equal((await runScoreAlerts({ store, log: logs() }, { scores, nowMs: NOW })).inserted, 0, 're-run: duplicate');
  assert.deepEqual(await runScoreAlerts({ store, log: logs() }, { scores: [], nowMs: NOW }), { status: 'ok', rules: null, matched: 0, inserted: 0 });
  const cap = { kind: 'binary', snapshot_date: '2026-12-01', snapshot_hour: 18, probability: 0.7, raw_sha256: 'h', created_at: '2026-12-01T18:00:10Z' };
  store.watch = null;
  const s2 = fakeStore({
    rules: [rule('rm', 'move', { minPp: 5 })],
    watch: new Map([[U1, new Set(['m'])]]),
    pairs: new Map([['m', { cur: cap, prev: { ...cap, snapshot_hour: 2, probability: 0.6 }, open: true }]]),
  });
  const m1 = await runSnapshotAlerts({ store: s2, log: logs() }, { runStartedAt: '2026-12-01T18:00:00Z', nowMs: Date.parse('2026-12-01T18:01:00Z') });
  assert.equal(m1.inserted, 1);
  const m2 = await runSnapshotAlerts({ store: s2, log: logs() }, { runStartedAt: '2026-12-01T18:00:00Z', nowMs: Date.parse('2026-12-01T18:01:00Z') });
  assert.equal(m2.inserted, 0);
});

// ── delivery ────────────────────────────────────────────────────────────────
test('alertChannels: dormant without keys; email needs key AND sender (loud otherwise); never required', () => {
  const warns = [];
  assert.deepEqual(
    alertChannels({}, (w) => warns.push(w)),
    { email: null, telegram: null },
  );
  assert.deepEqual(
    alertChannels({ RESEND_API_KEY: 'rk', TELEGRAM_BOT_TOKEN: ' ' }, (w) => warns.push(w)),
    { email: null, telegram: null },
  );
  assert.match(warns.join(), /ALERT_EMAIL_FROM/);
  const on = alertChannels({ RESEND_API_KEY: 'rk', ALERT_EMAIL_FROM: 'a@b.test', TELEGRAM_BOT_TOKEN: 'tg' });
  assert.equal(on.email.from, 'a@b.test');
  assert.ok(on.telegram);
});

function fakeFetch(handler = () => ({ ok: true, status: 200, body: { ok: true } })) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = handler(url, init);
    if (r instanceof Error) throw r;
    return { ok: r.ok, status: r.status, json: async () => r.body };
  };
  f.calls = calls;
  return f;
}

test('deliverAlerts: dormant without channels (no request, no read)', async () => {
  const store = fakeStore();
  const fetchImpl = fakeFetch();
  const r = await deliverAlerts({ store, log: logs(), fetchImpl }, [{ id: 'o1', rule_id: 'r', signal_kind: 'edge', signal_id: 'e1', payload: {} }], {
    channels: { email: null, telegram: null },
    rulesById: new Map([['r', usableRule(rule('r', 'edge', { email: true, telegramChatId: '1' }))]]),
    siteUrl: 'https://x.test',
  });
  assert.deepEqual(r, { status: 'dormant' });
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(store.calls.readCurrentRow.length, 0);
});

test('deliverAlerts: re-checks the book at send time; skips gone / absent / stale / untradable / below-rule; sends the rest', async () => {
  const r = usableRule(rule('r', 'edge', { minNetUsd: 5, minAnnualPct: 0, email: true, telegramChatId: '42' }));
  const row = (id, sid) => ({
    id,
    rule_id: 'r',
    user_id: U1,
    signal_kind: 'edge',
    signal_id: sid,
    payload: { rule: 'edge', net: 13, title: 'T', asOf: iso(NOW), booksSha256: 'b'.repeat(64), link: `/edge/${sid}` },
  });
  const current = {
    live: { payload: edge({ id: 'live' }), absentScans: 0 },
    absent: { payload: edge({ id: 'absent' }), absentScans: 1 },
    stale: { payload: edge({ id: 'stale', computedAt: iso(NOW - 4 * 60_000) }), absentScans: 0 },
    untr: { payload: edge({ id: 'untr', tradable: false }), absentScans: 0 },
    small: { payload: edge({ id: 'small', net: 2 }), absentScans: 0 },
  };
  const store = fakeStore({ current, emails: new Map([[U1, 'me@x.test']]) });
  const fetchImpl = fakeFetch();
  const log = logs();
  const out = await deliverAlerts(
    { store, log, fetchImpl, now: () => NOW },
    ['live', 'gone', 'absent', 'stale', 'untr', 'small'].map((s, i) => row(`o${i}`, s)),
    {
      channels: alertChannels({ RESEND_API_KEY: 'rk', ALERT_EMAIL_FROM: 'alerts@x.test', TELEGRAM_BOT_TOKEN: 'tg' }),
      rulesById: new Map([['r', r]]),
      siteUrl: 'https://x.test',
    },
  );
  assert.deepEqual(out, { status: 'ok', sent: 2, skippedRecheck: 5, failed: 0, deferred: 0 });
  assert.equal(store.calls.readCurrentRow.length, 6, 'every alert re-read its current row');
  const [email, tg] = fetchImpl.calls;
  assert.equal(email.url, RESEND_URL);
  assert.equal(email.init.headers.authorization, 'Bearer rk');
  assert.equal(email.init.headers['idempotency-key'], 'alert-o0');
  assert.deepEqual(email.body.to, ['me@x.test']);
  assert.match(email.body.text, /https:\/\/x\.test\/edge\/live/);
  assert.match(email.body.text, /books bbbbbb…bbbb/);
  assert.equal(tg.url, 'https://api.telegram.org/bottg/sendMessage');
  assert.equal(tg.body.chat_id, '42');
  assert.deepEqual(tg.body.link_preview_options, { is_disabled: true });
  assert.ok(!log.lines.some((l) => l.includes('Bearer')), 'credentials never logged');
});

test('deliverAlerts: scored / move alerts need no book; failures counted, never thrown; cap defers the rest', async () => {
  const r = usableRule(rule('r', 'scored', { telegramChatId: '7' }));
  const rows = [1, 2, 3].map((i) => ({
    id: `o${i}`,
    rule_id: 'r',
    user_id: U1,
    signal_kind: 'score',
    signal_id: `s${i}`,
    payload: { rule: 'scored', status: 'void', asOf: iso(NOW), booksSha256: null, link: '/track-record' },
  }));
  const store = fakeStore();
  const fetchImpl = fakeFetch((url) => (url.endsWith('sendMessage') ? { ok: false, status: 403, body: { ok: false } } : { ok: true, status: 200 }));
  const log = logs();
  const out = await deliverAlerts({ store, log, fetchImpl }, rows, {
    channels: alertChannels({ TELEGRAM_BOT_TOKEN: 'tg' }),
    rulesById: new Map([['r', r]]),
    siteUrl: 'https://x.test',
    maxSends: 2,
  });
  assert.deepEqual(out, { status: 'ok', sent: 0, skippedRecheck: 0, failed: 2, deferred: 1 });
  assert.equal(store.calls.readCurrentRow.length, 0);
  assert.ok(log.lines.some((l) => /TELEGRAM FAILED o1 telegram HTTP 403/.test(l)));
  assert.ok(!log.lines.join('\n').includes('bottg'), 'the bot credential is never logged');
});

test('adapters: network errors and timeouts become { ok: false }, never a throw', async () => {
  const boom = fakeFetch(() => new Error('ECONNRESET'));
  assert.deepEqual(await sendEmail({ fetchImpl: boom, cred: 'k', from: 'a@b', to: 'c@d', subject: 's', text: 't' }), {
    ok: false,
    error: 'resend: network error',
  });
  const timeout = fakeFetch(() => Object.assign(new Error('t'), { name: 'TimeoutError' }));
  assert.deepEqual(await sendTelegram({ fetchImpl: timeout, cred: 'k', chatId: '1', text: 't', timeoutMs: 5 }), {
    ok: false,
    error: 'telegram: timed out after 5 ms',
  });
  const bad = fakeFetch(() => ({ ok: true, status: 200, body: { ok: false } }));
  assert.equal((await sendTelegram({ fetchImpl: bad, cred: 'k', chatId: '1', text: 't' })).ok, false, 'Telegram ok:false is a failure');
});

// ── store (fake PostgREST client) ───────────────────────────────────────────
function fakeClient(result) {
  const calls = [];
  const chain = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'then') return (res, rej) => Promise.resolve(typeof result === 'function' ? result(calls) : result).then(res, rej);
        return (...args) => {
          calls.push([prop, ...args]);
          return chain;
        };
      },
    },
  );
  return {
    client: {
      from: (t) => {
        calls.push(['from', t]);
        return chain;
      },
    },
    calls,
  };
}

test('store: a missing alert table throws AlertsTablesMissing; inserts are ON CONFLICT DO NOTHING on (rule_id, dedupe_key)', async () => {
  const miss = fakeClient({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.alert_rules' in the schema cache" } });
  await assert.rejects(readEnabledRules(['edge'], miss.client), (e) => e.name === 'AlertsTablesMissing');
  const other = fakeClient({ data: null, error: { code: '42501', message: 'permission denied' } });
  await assert.rejects(readEnabledRules(['edge'], other.client), /alerts-store readEnabledRules: permission denied/);
  const ins = fakeClient({ data: [{ id: 'x' }], error: null });
  const got = await insertOutbox([{ rule_id: 'r', dedupe_key: 'k' }], ins.client);
  assert.deepEqual(got, [{ id: 'x' }]);
  const up = ins.calls.find((c) => c[0] === 'upsert');
  assert.deepEqual(up[2], { onConflict: 'rule_id,dedupe_key', ignoreDuplicates: true });
  const cur = fakeClient({ data: { edge: edge(), absent_scans: 2 }, error: null });
  assert.deepEqual(await readCurrentRow('edge', 'e1', cur.client), { payload: edge(), absentScans: 2 });
});

// ── integrations ────────────────────────────────────────────────────────────
const leg = (n, endDate) => ({ marketId: `m${n}`, question: `Q${n}`, key: n, yesToken: `y${n}`, noToken: `n${n}`, endDate, fee: 0 });
const structure = {
  family: 'threshold',
  direction: 'above',
  eventId: 'e1',
  eventTitle: 'Ladder',
  legs: [leg(1, '2027-03-31T00:00:00Z'), leg(2, '2027-06-30T00:00:00Z')],
};
const book = (p) => ({ asks: [{ price: String(p), size: '100' }] });
function scanDeps({ prev = new Map(), alerts }) {
  const logs2 = [];
  return {
    logs: logs2,
    deps: {
      ingest: {
        getBooks: async () =>
          new Map([
            ['y1', book(0.42)],
            ['n2', book(0.45)],
          ]),
      },
      store: {
        readUniverse: async () => ({ structures: [structure], feeSchedules: [{ feesEnabled: false }], refreshedAt: iso(NOW - 60_000) }),
        readCurrent: async () => prev,
        writeScan: async () => {},
      },
      log: (...a) => logs2.push(a.join(' ')),
      alerts,
    },
  };
}

test('scan integration: a complete scan ends with one alert; the next scan (id now current) adds none', async () => {
  const store = fakeStore({ rules: [rule('r1', 'edge', { minNetUsd: 5, minAnnualPct: 4 })] });
  let firstSeenOf = null;
  store.readFirstSeen = async (kind, ids) =>
    new Map(
      ids.map((id) => {
        firstSeenOf = id;
        return [id, '2026-12-01T12:00:01+00:00'];
      }),
    );
  const alerts = (ctx) => runScanAlerts({ store, log: () => {} }, ctx);
  const a = scanDeps({ alerts });
  const r1 = await runScan(a.deps, { budgetMs: 50_000, now: NOW });
  assert.equal(r1.status, 'complete');
  assert.equal(r1.alerts.status, 'ok');
  assert.equal(r1.alerts.inserted, 1);
  const [row] = [...store.outbox.values()];
  assert.equal(row.signal_id, firstSeenOf);
  assert.equal(row.payload.asOf, iso(NOW));
  assert.match(row.payload.booksSha256, /^[0-9a-f]{64}$/);
  assert.equal(row.payload.link, `/edge/${encodeURIComponent(firstSeenOf)}`);
  // second scan: the store now returns the id in prev with its first_seen_at
  const b = scanDeps({
    alerts,
    prev: new Map([
      [
        firstSeenOf,
        {
          logged: { id: firstSeenOf, tradable: true, net: 13, shares: 100, netPerShare: 0.13, computedAt: iso(NOW) },
          firstSeenAt: '2026-12-01T12:00:01+00:00',
        },
      ],
    ]),
  });
  const r2 = await runScan(b.deps, { budgetMs: 50_000, now: NOW + 60_000 });
  assert.equal(r2.alerts.inserted, 0);
  assert.equal(r2.alerts.duplicates, 1);
  assert.equal(store.outbox.size, 1);
});

test('scan integration: an alert failure or missing tables never fails the scan', async () => {
  const thrower = scanDeps({
    alerts: async () => {
      throw new Error('kaboom');
    },
  });
  const r = await runScan(thrower.deps, { budgetMs: 50_000, now: NOW });
  assert.equal(r.status, 'complete');
  assert.deepEqual(r.alerts, { status: 'failed' });
  assert.ok(thrower.logs.some((l) => /ALERTS FAILED .*kaboom/.test(l)));
  const off = scanDeps({ alerts: (ctx) => runScanAlerts({ store: fakeStore({ missing: true }), log: () => {} }, ctx) });
  const r2 = await runScan(off.deps, { budgetMs: 50_000, now: NOW });
  assert.equal(r2.status, 'complete');
  assert.deepEqual(r2.alerts, { status: 'off_no_table' });
  const none = scanDeps({});
  assert.equal('alerts' in (await runScan(none.deps, { budgetMs: 50_000, now: NOW })), false, 'no alerts dep, no field');
});

test('scan integration: untradable edges (deadline unverified) and stale books never alert', async () => {
  const store = fakeStore({
    rules: [rule('r1', 'edge', { minNetUsd: 1, minAnnualPct: 0 }), rule('r2', 'order_break', { minNetUsd: 1 })],
    firstSeen: new Proxy({}, { get: () => iso(NOW) }),
    watch: new Map([[U1, new Set(['dl'])]]),
  });
  const dl = { ...structure, family: 'deadline', eventSlug: 'dl' }; // deadline pair without the allow-list verification: untradable
  const a = scanDeps({ alerts: (ctx) => runScanAlerts({ store, log: () => {} }, ctx) });
  a.deps.store.readUniverse = async () => ({ structures: [dl], feeSchedules: [{ feesEnabled: false }], refreshedAt: iso(NOW - 60_000) });
  const r = await runScan(a.deps, { budgetMs: 50_000, now: NOW });
  assert.equal(r.status, 'complete');
  assert.equal(r.tradable, 0);
  assert.equal(r.alerts.matched, 0);
  assert.equal(store.outbox.size, 0);
  // a stale payload in next (cannot come from a live scan, but the predicate holds anyway)
  const stale = await runScanAlerts({ store, log: () => {} }, { edges: new Map([['e1', edge({ computedAt: iso(NOW - 5 * 60_000) })]]), nowMs: NOW });
  assert.equal(stale.matched, 0);
});

test('score integration: onScored hands the inserted rows to the scored rules; a hook failure never stops scoring', async () => {
  const p = {
    id: 'a',
    tradable: true,
    net: 5,
    shares: 10,
    perShareCost: 0.9,
    gross: 5.1,
    payout: 1,
    eventTitle: 'Event A',
    legs: [
      { marketId: 'm1', token: 'y1', side: 'YES' },
      { marketId: 'm2', token: 'n2', side: 'NO' },
    ],
  };
  const final = (id) => ({
    id,
    closed: true,
    umaResolutionStatus: 'resolved',
    outcomes: '["Yes","No"]',
    outcomePrices: '["1","0"]',
    closedTime: '2026-12-01 00:00:00+00',
  });
  const got = [];
  const deps = {
    store: {
      readUnscoredSignalLogs: async () => [{ kind: 'edge', signalId: 'a', events: [{ seq: 3, kind: 'opened', payload: p }], anchorSeq: 3 }],
      readLiveScores: async () => new Map(),
      insertScores: async (rows) =>
        rows.map((r, i) => ({ id: 100 + i, kind: r.kind, signal_id: r.signalId, basis: r.basis, event_seq: r.eventSeq, supersedes: null })),
    },
    ingest: {
      getClosedMarkets: async () =>
        new Map([
          ['m1', final('m1')],
          ['m2', final('m2')],
        ]),
    },
    log: () => {},
    onScored: (rows) => got.push(...rows),
  };
  const r = await runScore(deps, { now: Date.parse('2026-12-07T12:00:00Z'), budgetMs: 50_000 });
  assert.equal(r.status, 'complete');
  assert.equal(got.length, 1);
  assert.deepEqual(
    { id: got[0].id, kind: got[0].kind, signalId: got[0].signalId, basis: got[0].basis, status: got[0].status, title: got[0].title },
    { id: 100, kind: 'edge', signalId: 'a', basis: 'qualified', status: 'scored', title: 'Event A' },
  );
  const store = fakeStore({ rules: [rule('rs', 'scored')] });
  const a = await runScoreAlerts({ store, log: () => {} }, { scores: got, nowMs: NOW });
  assert.equal(a.inserted, 1);
  assert.equal([...store.outbox.values()][0].dedupe_key, 'a|score@100');
  const throwing = {
    ...deps,
    onScored: () => {
      throw new Error('hook');
    },
  };
  assert.equal((await runScore(throwing, { now: Date.parse('2026-12-07T12:00:00Z'), budgetMs: 50_000 })).status, 'complete');
  assert.deepEqual(insertedScores([], [{ id: 1 }]), [], 'unknown inserted rows are ignored');
});

// ── words ───────────────────────────────────────────────────────────────────
test('format: headlines, rule summaries, notices, bell label; the message carries as-of, hash and an absolute link', () => {
  assert.equal(alertHeadline({ rule: 'edge', net: 12.4, annualized: 0.183 }), 'Guaranteed edge: $12.40 net, 18.3%/yr');
  assert.equal(alertHeadline({ rule: 'move', from: 0.71, to: 0.62 }), 'Moved −9.0pp: 71% to 62%');
  assert.equal(alertHeadline({ rule: 'scored', status: 'scored', won: true, pnl: 4.18 }), 'Scored: paid, +$4.18');
  assert.equal(ruleSummary('edge', { minNetUsd: 5, minAnnualPct: 4 }), 'Guaranteed edges of $5.00 net or more, at 4%/yr or more');
  assert.equal(ruleSummary('edge', { minNetUsd: 5, minAnnualPct: 0 }), 'Guaranteed edges of $5.00 net or more');
  assert.equal(pageNotice({ e: 'failed', ref: 'abc123' }).ref, 'abc123');
  assert.equal(pageNotice({ e: 'failed', ref: '<script>' }).ref, null);
  assert.equal(pageNotice({ e: 'nope' }), null);
  assert.equal(pageNotice({ done: 'added' }).tone, 'ok');
  assert.equal(bellLabel(null), 'Alerts');
  assert.equal(bellLabel(3), 'Alerts, 3 unread');
  assert.equal(bellLabel(140), 'Alerts, 99+ unread'); // the label names the visible capped number (axe label-content-name-mismatch)
  assert.equal(bellCount(140), '99+');
  const m = alertMessage(
    { rule: 'signal', evUsd: 3.8, side: 'NO', title: 'Q?', asOf: '2026-12-17T14:47:09Z', booksSha256: 'a'.repeat(64), link: '/calibration/1' },
    'https://site.test',
  );
  assert.match(m.text, /As of Dec 17, 14:47 UTC · books aaaaaa…aaaa/);
  assert.match(m.text, /https:\/\/site\.test\/calibration\/1/);
  const rows = inboxRows([{ id: 1, read_at: null, created_at: 'x', payload: { rule: 'edge', link: '//evil.test/x' } }]);
  assert.equal(rows[0].link, null, 'only same-site relative links');
  assert.equal(rows[0].unread, true);
});
