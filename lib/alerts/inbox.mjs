// lib/alerts/inbox.mjs — the signed-in user's alerts and rules (plan 6.2). Holds NO secrets and builds NO client:
// every function takes the caller's already-authenticated supabase-js client (anon key + the user's session), so it
// runs as `authenticated` and RLS (migration 0033: user_id = auth.uid()) is the guard. It never pre-checks
// ownership and never uses the service role (the lib/watchlist.mjs pattern). A missing table (0033 not applied)
// comes back as status 'no_table', never as a crash.

import { isMissingTable } from '../db/postgrest.mjs';
import { RULE_KINDS, parseRuleParams, MAX_RULES_PER_USER } from './rules.mjs';

export const INBOX_LIMIT = 50;
const missing = (e) => isMissingTable(e, 'alert_outbox') || isMissingTable(e, 'alert_rules');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AlertsError extends Error {
  /** @param {string} code @param {string} [message] */
  constructor(code, message = code) {
    super(message);
    this.name = 'AlertsError';
    this.code = code;
  }
}

/**
 * The page's read: newest alerts first (capped), the unread count, and the user's rules (oldest first).
 * @returns {Promise<{ status: 'ok', alerts: any[], unread: number, rules: any[] } | { status: 'no_table' }>}
 */
export async function readAlertsPage(sb, { limit = INBOX_LIMIT } = {}) {
  const [a, u, r] = await Promise.all([
    sb.from('alert_outbox').select('id, rule_id, signal_id, signal_kind, payload, created_at, read_at').order('created_at', { ascending: false }).limit(limit),
    sb.from('alert_outbox').select('id', { count: 'exact', head: true }).is('read_at', null),
    sb.from('alert_rules').select('id, kind, params, enabled, created_at').order('created_at', { ascending: true }),
  ]);
  for (const x of [a, u, r]) {
    if (x.error && missing(x.error)) return { status: 'no_table' };
    if (x.error) throw new AlertsError('read_failed', `alerts read: ${x.error.message}`);
  }
  return { status: 'ok', alerts: a.data ?? [], unread: u.count ?? 0, rules: r.data ?? [] };
}

/** The bell's number: unread alerts, or null when it cannot be read (no table, no session, an error). Cheap: a
 *  head count on the partial unread index. Never throws. */
export async function unreadCount(sb) {
  try {
    const { count, error } = await sb.from('alert_outbox').select('id', { count: 'exact', head: true }).is('read_at', null);
    return error || !Number.isInteger(count) ? null : count;
  } catch {
    return null;
  }
}

const checkId = (id) => {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new AlertsError('bad_id');
  return id;
};
const done = (res, what) => {
  if (res.error && missing(res.error)) throw new AlertsError('no_table');
  if (res.error) throw new AlertsError('write_failed', `${what}: ${res.error.message}`);
  return res;
};

/** Mark one alert read (RLS: only your own). */
export async function markRead(sb, id, nowIso = new Date().toISOString()) {
  done(await sb.from('alert_outbox').update({ read_at: nowIso }).eq('id', checkId(id)).is('read_at', null), 'markRead');
}

/** Mark every unread alert of yours read. */
export async function markAllRead(sb, nowIso = new Date().toISOString()) {
  done(await sb.from('alert_outbox').update({ read_at: nowIso }).is('read_at', null), 'markAllRead');
}

/**
 * Add a rule for `uid` (the verified session user; RLS rejects any other id). Params are validated first.
 * @param {any} sb @param {string} uid @param {string} kind @param {Record<string, unknown>} raw form fields
 */
export async function createRule(sb, uid, kind, raw) {
  if (!RULE_KINDS.includes(kind)) throw new AlertsError('bad_kind');
  const p = parseRuleParams(kind, raw);
  if (!p.ok) throw new AlertsError('bad_params', ('errors' in p ? p.errors : []).join('; '));
  const have = done(await sb.from('alert_rules').select('id', { count: 'exact', head: true }), 'count rules');
  if ((have.count ?? 0) >= MAX_RULES_PER_USER) throw new AlertsError('too_many');
  done(await sb.from('alert_rules').insert({ user_id: uid, kind, params: p.params, enabled: true }), 'createRule');
}

/** Change a rule's thresholds and delivery (its kind is read back, never taken from the form). */
export async function updateRuleParams(sb, id, raw) {
  const got = done(await sb.from('alert_rules').select('kind').eq('id', checkId(id)).maybeSingle(), 'read rule');
  if (!got.data) throw new AlertsError('not_found');
  const p = parseRuleParams(got.data.kind, raw);
  if (!p.ok) throw new AlertsError('bad_params', ('errors' in p ? p.errors : []).join('; '));
  done(await sb.from('alert_rules').update({ params: p.params }).eq('id', id), 'updateRuleParams');
}

/** Pause or resume a rule. */
export async function setRuleEnabled(sb, id, enabled) {
  done(
    await sb
      .from('alert_rules')
      .update({ enabled: enabled === true })
      .eq('id', checkId(id)),
    'setRuleEnabled',
  );
}

/** Delete a rule (its alerts stay in the inbox: rule_id is set null). */
export async function deleteRule(sb, id) {
  done(await sb.from('alert_rules').delete().eq('id', checkId(id)), 'deleteRule');
}
