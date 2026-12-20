// lib/alerts/store.mjs — Alerts v1 storage for the CRONS (SERVER-ONLY: the service-role client, which bypasses RLS).
// The signed-in user's own reads and writes (/alerts, the bell) go through lib/alerts/inbox.mjs with the session
// client instead, so RLS (migration 0033) is their guard. Every function takes an optional client (tests inject fakes).
//
// A missing alert table (0033 not applied) throws AlertsTablesMissing: the runner turns it into "alerts off" (logged
// loudly, the cron's own result untouched). Any other error is thrown as is.

import { serviceClient, isMissingTable, isMissingColumn } from '../db/service.mjs';

export const RULES_TABLE = 'alert_rules';
export const OUTBOX_TABLE = 'alert_outbox';
/** Enabled rules one run reads at most (MAX_RULES_PER_USER × users is far below this; hitting it is logged). */
export const RULES_READ_CAP = 1000;
const CHUNK = 200;

const db = () => serviceClient('alerts-store');

export class AlertsTablesMissing extends Error {
  constructor(table) {
    super(`${table} is missing: apply migration 0033_alerts.sql`);
    this.name = 'AlertsTablesMissing';
    this.table = table;
  }
}

const fail = (what, error, table) => {
  if (table && isMissingTable(error, table)) throw new AlertsTablesMissing(table);
  throw new Error(`alerts-store ${what}: ${error.message}`);
};
const chunks = (arr, n = CHUNK) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

/** Enabled rules of these kinds, oldest first. @returns {Promise<{ rows: any[], capped: boolean }>} */
export async function readEnabledRules(kinds, client = db()) {
  const { data, error } = await client
    .from(RULES_TABLE)
    .select('id, user_id, kind, params, enabled')
    .eq('enabled', true)
    .in('kind', kinds)
    .order('created_at', { ascending: true })
    .limit(RULES_READ_CAP);
  if (error) fail('readEnabledRules', error, RULES_TABLE);
  return { rows: data ?? [], capped: (data ?? []).length >= RULES_READ_CAP };
}

/**
 * user id -> every market id on that user's personal watchlist or on the watchlist of an org they are an ACTIVE member
 * of (the my_visible_watchlist set, read with the service role for many users at once).
 * @param {string[]} userIds
 * @returns {Promise<Map<string, Set<string>>>}
 */
export async function readWatchByUser(userIds, client = db()) {
  const out = new Map();
  const add = (u, m) => {
    if (!out.has(u)) out.set(u, new Set());
    out.get(u).add(String(m));
  };
  for (const part of chunks([...new Set(userIds)])) {
    const pw = await client.from('personal_watchlist').select('user_id, market_id').in('user_id', part);
    if (pw.error) fail('readWatchByUser personal', pw.error);
    for (const r of pw.data ?? []) add(r.user_id, r.market_id);
    const mem = await client.from('org_membership').select('user_id, org_id').in('user_id', part).eq('status', 'active');
    if (mem.error) fail('readWatchByUser membership', mem.error);
    const usersOfOrg = new Map();
    for (const r of mem.data ?? []) {
      if (!usersOfOrg.has(r.org_id)) usersOfOrg.set(r.org_id, []);
      usersOfOrg.get(r.org_id).push(r.user_id);
    }
    for (const orgs of chunks([...usersOfOrg.keys()])) {
      const ow = await client.from('org_watchlist').select('org_id, market_id').in('org_id', orgs);
      if (ow.error) fail('readWatchByUser org', ow.error);
      for (const r of ow.data ?? []) for (const u of usersOfOrg.get(r.org_id) ?? []) add(u, r.market_id);
    }
  }
  return out;
}

const CURRENT = { edge: { table: 'edges_current', col: 'edge' }, calibration: { table: 'calibration_current', col: 'signal' } };

/** id -> first_seen_at of the current open episode, for ids of one kind ('edge' | 'calibration'). */
export async function readFirstSeen(kind, ids, client = db()) {
  const t = CURRENT[kind];
  if (!t) throw new Error(`alerts-store readFirstSeen: unknown kind ${kind}`);
  const out = new Map();
  for (const part of chunks([...new Set(ids)])) {
    const { data, error } = await client.from(t.table).select('id, first_seen_at').in('id', part);
    if (error) fail(`readFirstSeen ${t.table}`, error);
    for (const r of data ?? []) out.set(r.id, r.first_seen_at);
  }
  return out;
}

/**
 * The signal's CURRENT row for the send-time re-check: { payload, absentScans } or null when it is gone (closed).
 * Without migration 0028's absent_scans column the row reads as present (absentScans 0), logged by the scan already.
 */
export async function readCurrentRow(kind, id, client = db()) {
  const t = CURRENT[kind];
  if (!t) return null;
  let r = await client.from(t.table).select(`${t.col}, absent_scans`).eq('id', id).maybeSingle();
  if (r.error && isMissingColumn(r.error, 'absent_scans')) r = await client.from(t.table).select(t.col).eq('id', id).maybeSingle();
  if (r.error) fail(`readCurrentRow ${t.table}`, r.error);
  if (!r.data) return null;
  return { payload: r.data[t.col], absentScans: Number(r.data.absent_scans ?? 0) };
}

/** Insert alert rows; a (rule_id, dedupe_key) already there is skipped by the DB (ON CONFLICT DO NOTHING).
 *  @returns {Promise<any[]>} only the rows this call inserted */
export async function insertOutbox(rows, client = db()) {
  const inserted = [];
  for (const part of chunks(rows)) {
    const { data, error } = await client
      .from(OUTBOX_TABLE)
      .upsert(part, { onConflict: 'rule_id,dedupe_key', ignoreDuplicates: true })
      .select('id, user_id, rule_id, signal_id, signal_kind, payload, created_at');
    if (error) fail('insertOutbox', error, OUTBOX_TABLE);
    inserted.push(...(data ?? []));
  }
  return inserted;
}

/** user id -> profile email (for email delivery). */
export async function readEmails(userIds, client = db()) {
  const out = new Map();
  for (const part of chunks([...new Set(userIds)])) {
    const { data, error } = await client.from('profiles').select('id, email').in('id', part);
    if (error) fail('readEmails', error);
    for (const r of data ?? []) if (typeof r.email === 'string' && r.email.includes('@')) out.set(r.id, r.email);
  }
  return out;
}

/**
 * For the move rule: per market, its newest two CRON history captures (newest first), its title and whether it is
 * open. Reads captures from the last `days` UTC days only (two per day at most).
 * @returns {Promise<Map<string, { cur: any, prev: any, open: boolean, title: string|null }>>}
 */
export async function readMovePairs(marketIds, { sinceDate }, client = db()) {
  const out = new Map();
  // 50 markets × ≤ 2 captures a day × ≤ 4 days stays far under the 1,000-row cap (gotcha 13)
  for (const part of chunks([...new Set(marketIds)], 50)) {
    const h = await client
      .from('market_history')
      .select('market_id, snapshot_date, snapshot_hour, kind, probability, dominant_outcome, dominant_prob, raw_sha256, created_at')
      .in('market_id', part)
      .eq('source', 'cron')
      .gte('snapshot_date', sinceDate)
      .order('market_id', { ascending: true })
      .order('snapshot_date', { ascending: false })
      .order('snapshot_hour', { ascending: false })
      .limit(1000);
    if (h.error) fail('readMovePairs history', h.error);
    const m = await client.from('markets').select('id, title, resolution_status').in('id', part);
    if (m.error) fail('readMovePairs markets', m.error);
    const meta = new Map((m.data ?? []).map((r) => [r.id, r]));
    const byId = new Map();
    for (const r of h.data ?? []) {
      if (!byId.has(r.market_id)) byId.set(r.market_id, []);
      const list = byId.get(r.market_id);
      if (list.length < 2) list.push(r);
    }
    for (const [id, list] of byId) {
      const mm = meta.get(id);
      out.set(id, { cur: list[0] ?? null, prev: list[1] ?? null, open: mm?.resolution_status === 'open', title: mm?.title ?? null });
    }
  }
  return out;
}
