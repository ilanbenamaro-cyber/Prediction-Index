// lib/alerts/deliver.mjs — the email (Resend) and Telegram adapters of Alerts v1 (plan 6.2), and the send loop.
//
// DORMANT until a key exists (lib/flags.mjs alertChannels: RESEND_API_KEY + ALERT_EMAIL_FROM, TELEGRAM_BOT_TOKEN;
// owner item O7): with no channel the loop returns at once, makes no request and reads nothing. In-app delivery is the
// outbox row itself and needs no adapter.
//
// Re-check at send time: an alert about a book (edge, signal, order_break) re-reads the signal's CURRENT row right
// before sending and is skipped unless it is still alertable (tradable, fresh, present: lib/alerts/rules.mjs) and still
// clears the rule. A scored or move alert has no live book to re-check. The outbox row stays either way (the inbox
// shows what fired); only the push is skipped. Never throws: every failure is counted and logged, so delivery can never
// fail the cron run. Credentials never appear in a log line or a returned error.

import { alertable, edgeClears, signalClears } from './rules.mjs';
import { alertMessage } from '../alerts-format.mjs';

export const SEND_TIMEOUT_MS = 5_000;
/** Pushes one run sends at most (the rest stay in the inbox; logged). */
export const MAX_SENDS_PER_RUN = 25;
export const RESEND_URL = 'https://api.resend.com/emails';
export const TELEGRAM_API = 'https://api.telegram.org';

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const authHeader = (cred) => ['Bearer', cred].join(' ');
const failText = (who, e, timeoutMs) => `${who}: ${e?.name === 'TimeoutError' ? `timed out after ${timeoutMs} ms` : 'network error'}`;

/**
 * POST one email through Resend. Never throws. @returns {Promise<{ ok: boolean, status?: number, error?: string }>}
 * @param {{ fetchImpl: typeof fetch, cred: string, from: string, to: string, subject: string, text: string,
 *           idempotency?: string, timeoutMs?: number }} a
 */
export async function sendEmail({ fetchImpl, cred, from, to, subject, text, idempotency, timeoutMs = SEND_TIMEOUT_MS }) {
  try {
    /** @type {Record<string, string>} */
    const headers = { authorization: authHeader(cred), 'content-type': 'application/json' };
    if (idempotency) headers['idempotency-key'] = idempotency;
    const res = await fetchImpl(RESEND_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ from, to: [to], subject, text, html: `<pre style="font-family:inherit;white-space:pre-wrap">${escapeHtml(text)}</pre>` }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status, error: `resend HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: failText('resend', e, timeoutMs) };
  }
}

/**
 * Send one Telegram message (sendMessage, link preview off). Never throws; the bot credential is only in the URL.
 * @param {{ fetchImpl: typeof fetch, cred: string, chatId: string, text: string, timeoutMs?: number }} a
 */
export async function sendTelegram({ fetchImpl, cred, chatId, text, timeoutMs = SEND_TIMEOUT_MS }) {
  try {
    const res = await fetchImpl(`${TELEGRAM_API}/bot${cred}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    let ok = res.ok;
    if (ok) {
      const body = await res.json().catch(() => null);
      ok = body?.ok === true;
    }
    return ok ? { ok: true, status: res.status } : { ok: false, status: res.status, error: `telegram HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: failText('telegram', e, timeoutMs) };
  }
}

/** Is the signal behind this alert still worth pushing? (edge / calibration only; others have no live book) */
export async function stillLive(store, row, rule, nowMs) {
  if (row.signal_kind !== 'edge' && row.signal_kind !== 'calibration') return true;
  const cur = await store.readCurrentRow(row.signal_kind, row.signal_id);
  if (!cur || !alertable(cur.payload, { nowMs, absentScans: cur.absentScans })) return false;
  if (!rule) return true;
  return row.signal_kind === 'edge' ? edgeClears(rule, cur.payload) : signalClears(rule, cur.payload);
}

/**
 * Push freshly inserted outbox rows to the channels their rules ask for.
 * @param {{ fetchImpl?: typeof fetch, store: { readCurrentRow: Function, readEmails: Function }, log: Function, now?: () => number }} deps
 * @param {any[]} inserted rows insertOutbox returned
 * @param {{ channels: { email: any, telegram: any }, rulesById: Map<string, any>, siteUrl: string, maxSends?: number }} o
 * @returns {Promise<{ status: string, sent?: number, skippedRecheck?: number, failed?: number, deferred?: number }>}
 */
export async function deliverAlerts(deps, inserted, { channels, rulesById, siteUrl, maxSends = MAX_SENDS_PER_RUN }) {
  if (!channels?.email && !channels?.telegram) return { status: 'dormant' };
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const wanted = (inserted ?? []).filter((r) => {
    const p = rulesById.get(r.rule_id)?.params;
    return p && ((channels.email && p.email) || (channels.telegram && p.telegramChatId));
  });
  const out = { status: 'ok', sent: 0, skippedRecheck: 0, failed: 0, deferred: Math.max(0, wanted.length - maxSends) };
  if (!wanted.length) return out;
  if (out.deferred) deps.log('[alerts] DELIVERY CAPPED', JSON.stringify({ wanted: wanted.length, maxSends }));
  let emails = new Map();
  if (channels.email && wanted.some((r) => rulesById.get(r.rule_id)?.params?.email)) {
    try {
      emails = await deps.store.readEmails(wanted.map((r) => r.user_id));
    } catch (e) {
      deps.log('[alerts] EMAIL LOOKUP FAILED', e?.message ?? String(e));
    }
  }
  for (const row of wanted.slice(0, maxSends)) {
    const rule = rulesById.get(row.rule_id);
    let live;
    try {
      live = await stillLive(deps.store, row, rule, now());
    } catch (e) {
      out.failed++;
      deps.log('[alerts] RE-CHECK FAILED', row.id, e?.message ?? String(e));
      continue;
    }
    if (!live) {
      out.skippedRecheck++;
      continue;
    }
    const msg = alertMessage(row.payload, siteUrl);
    if (channels.email && rule.params.email) {
      const to = emails.get(row.user_id);
      const r = to
        ? await sendEmail({
            fetchImpl,
            cred: channels.email.cred,
            from: channels.email.from,
            to,
            subject: msg.subject,
            text: msg.text,
            idempotency: `alert-${row.id}`,
          })
        : { ok: false, error: 'no email on the profile' };
      if (r.ok) out.sent++;
      else {
        out.failed++;
        deps.log('[alerts] EMAIL FAILED', row.id, r.error);
      }
    }
    if (channels.telegram && rule.params.telegramChatId) {
      const r = await sendTelegram({ fetchImpl, cred: channels.telegram.cred, chatId: rule.params.telegramChatId, text: msg.text });
      if (r.ok) out.sent++;
      else {
        out.failed++;
        deps.log('[alerts] TELEGRAM FAILED', row.id, r.error);
      }
    }
  }
  return out;
}
