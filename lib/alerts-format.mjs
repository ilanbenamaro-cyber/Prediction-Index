// lib/alerts-format.mjs — the words of Alerts v1 (plan 6.2): rule summaries, alert headlines and the plain-text
// message the email / Telegram adapters send. PURE and client-safe (numbers through lib/fmt.mjs only), so the inbox,
// the rule editor, the bell and the adapters say the same thing.
import { fmtUsd, fmtPct, fmtPp, fmtNum, fmtDateTime, DASH } from './fmt.mjs';

/** What each rule kind is called on the page (the form's kind picker and each rule's heading). */
export const RULE_KIND_LABEL = Object.freeze({
  edge: 'New guaranteed edge',
  signal: 'New statistical signal',
  order_break: 'Order break on a watched ladder',
  move: 'Watched market moved',
  scored: 'Signal scored',
});

/** One line per kind under the picker: what fires it. */
export const RULE_KIND_HELP = Object.freeze({
  edge: 'A tradable guaranteed edge opens with at least this net profit and annualized return.',
  signal: 'A tradable statistical signal opens with at least this expected profit.',
  order_break: 'A later date on a ladder you watch prices below an earlier one, and the screener can trade it.',
  move: 'A market on your watchlist moves at least this many points between two daily snapshots.',
  scored: 'A counted signal resolves and gets its score on the track record.',
});

/** Kind of opportunity an alert is about, for the KindBadge: guaranteed | statistical | null (no badge).
 *  @returns {'guaranteed' | 'statistical' | null} */
export function alertBadgeKind(payload) {
  const r = payload?.rule;
  if (r === 'edge' || r === 'order_break') return 'guaranteed';
  if (r === 'signal') return 'statistical';
  if (r === 'scored') return payload?.signalKind === 'calibration' ? 'statistical' : 'guaranteed';
  return null;
}

/** A rule as one sentence: "Guaranteed edges of $5.00 net or more, at 4%/yr or more". */
export function ruleSummary(kind, params = {}) {
  switch (kind) {
    case 'edge': {
      const yr =
        Number(params.minAnnualPct) > 0 ? `, at ${fmtNum(params.minAnnualPct, { digits: Number.isInteger(params.minAnnualPct) ? 0 : 1 })}%/yr or more` : '';
      return `Guaranteed edges of ${fmtUsd(params.minNetUsd)} net or more${yr}`;
    }
    case 'signal':
      return `Statistical signals worth ${fmtUsd(params.minEvUsd)} or more (expected)`;
    case 'order_break':
      return `Tradable order breaks of ${fmtUsd(params.minNetUsd)} net or more on ladders you watch`;
    case 'move':
      return `Moves of ${fmtNum(params.minPp, { digits: Number.isInteger(params.minPp) ? 0 : 1 })} points or more on your watchlist`;
    case 'scored':
      return 'Every counted signal when it is scored';
    default:
      return 'Unknown rule';
  }
}

/** Delivery for a rule, as shown under it: "In-app", "In-app and email", "In-app, email and Telegram". */
export function deliverySummary(params = {}, channels = { email: false, telegram: false }) {
  const extra = [];
  if (channels.email && params.email) extra.push('email');
  if (channels.telegram && params.telegramChatId) extra.push('Telegram');
  if (!extra.length) return 'In-app';
  return extra.length === 1 ? `In-app and ${extra[0]}` : `In-app, ${extra[0]} and ${extra[1]}`;
}

/** An alert's headline (the inbox row's first line, the email subject, the Telegram message's first line). */
export function alertHeadline(payload) {
  const p = payload ?? {};
  switch (p.rule) {
    case 'edge': {
      const yr = Number.isFinite(p.annualized) ? `, ${fmtPct(p.annualized, { digits: 1 })}/yr` : '';
      return `Guaranteed edge: ${fmtUsd(p.net, { floor: true })} net${yr}`;
    }
    case 'order_break':
      return `Order break you can trade: ${fmtUsd(p.net, { floor: true })} net`;
    case 'signal':
      return `Statistical signal: ${fmtUsd(p.evUsd, { floor: true })} expected${p.side ? ` on ${p.side}` : ''}`;
    case 'move':
      return `Moved ${fmtPp(Number(p.to) - Number(p.from) || 0)}: ${fmtPct(p.from)} to ${fmtPct(p.to)}`;
    case 'scored':
      if (p.status === 'void') return 'Scored: void (no clean outcome)';
      return p.won === true
        ? `Scored: paid, ${fmtUsd(p.pnl, { sign: true })}`
        : p.won === false
          ? `Scored: missed, ${fmtUsd(p.pnl, { sign: true })}`
          : `Scored: ${fmtUsd(p.pnl, { sign: true })}`;
    default:
      return 'Alert';
  }
}

/** What the alert is about (the market or event title), never empty. */
export const alertSubject = (payload) => (typeof payload?.title === 'string' && payload.title.trim() ? payload.title.trim() : DASH);

/** "as of Dec 17, 14:47 UTC · books 3f9a…c21e" pieces for the proof line. */
export function proofBits(payload) {
  const hash = typeof payload?.booksSha256 === 'string' && payload.booksSha256.length >= 12 ? payload.booksSha256 : null;
  return {
    asOf: fmtDateTime(payload?.asOf),
    hashShort: hash ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : null,
    hashLabel: payload?.rule === 'scored' ? 'resolution' : payload?.rule === 'move' ? 'record' : 'books',
  };
}

/** "3 unread" for the bell's accessible name; 0 → "No unread alerts"; null (count unknown) → "Alerts". */
export function bellLabel(count) {
  if (count == null) return 'Alerts';
  if (count <= 0) return 'Alerts, none unread';
  return `Alerts, ${bellCount(count)} unread`; // names the number shown on the bell ("99+"), so the label matches it
}

/** The number on the bell: "1"…"99", then "99+". */
export const bellCount = (count) => (count > 99 ? '99+' : String(count));

/**
 * The plain-text message an adapter sends: headline, subject, proof line, absolute link.
 * @param {any} payload @param {string} siteUrl absolute origin, no trailing slash
 */
export function alertMessage(payload, siteUrl) {
  const b = proofBits(payload);
  const link = typeof payload?.link === 'string' && payload.link.startsWith('/') ? `${siteUrl}${payload.link}` : siteUrl;
  const proof = `As of ${b.asOf}${b.hashShort ? ` · ${b.hashLabel} ${b.hashShort}` : ''}`;
  const lines = [alertHeadline(payload), alertSubject(payload), proof, link];
  if (payload?.rule === 'edge' || payload?.rule === 'order_break' || payload?.rule === 'signal') {
    lines.push('Re-checked against the live book when this was sent. Prices move: check the book before you trade.');
  }
  return { subject: alertHeadline(payload), text: lines.join('\n'), link };
}

// ── the /alerts page model ───────────────────────────────────────────────────────────────────────────────────

/** What a finished action says (/alerts?done=<code>). */
export const DONE_TEXT = Object.freeze({
  read: 'Marked as read.',
  all_read: 'All alerts marked as read.',
  added: 'Rule added. It runs from the next scan.',
  saved: 'Rule saved.',
  paused: 'Rule paused. It sends nothing until you resume it.',
  resumed: 'Rule resumed.',
  deleted: 'Rule deleted. Its past alerts stay in your inbox.',
});

/** What a refused action says (/alerts?e=<code>): what went wrong and what to do. */
export const ERROR_TEXT = Object.freeze({
  auth: 'Your session has ended. Sign in again, then retry.',
  bad_id: 'That alert or rule was not found. Reload the page and try again.',
  bad_kind: 'Choose what the rule watches, then add it.',
  bad_params: 'A number is out of range. Each field shows its allowed range.',
  too_many: 'You have the maximum of 20 rules. Delete one to add another.',
  not_found: 'That rule no longer exists.',
  no_table: 'Alerts are not set up on this server yet.',
  failed: 'That change was not saved.',
});

const REF_RE = /^[0-9a-f]{6,16}$/;
const one = (v) => (Array.isArray(v) ? v[0] : v);

/** The notice under the page header from the URL, or null.
 *  @returns {{ tone: 'ok' | 'error', text: string, ref: string | null } | null} */
export function pageNotice(sp = {}) {
  const done = one(sp.done);
  const e = one(sp.e);
  if (typeof e === 'string' && Object.hasOwn(ERROR_TEXT, e)) {
    const ref = one(sp.ref);
    return { tone: 'error', text: ERROR_TEXT[e], ref: e === 'failed' && typeof ref === 'string' && REF_RE.test(ref) ? ref : null };
  }
  if (typeof done === 'string' && Object.hasOwn(DONE_TEXT, done)) return { tone: 'ok', text: DONE_TEXT[done], ref: null };
  return null;
}

/** Inbox rows from outbox rows (newest first as read). */
export function inboxRows(alerts = []) {
  return alerts.map((a) => {
    const p = a?.payload ?? {};
    const b = proofBits(p);
    return {
      id: String(a.id),
      unread: a.read_at == null,
      headline: alertHeadline(p),
      subject: alertSubject(p),
      badge: alertBadgeKind(p),
      asOf: b.asOf,
      asOfIso: isoOrNull(p.asOf),
      hashShort: b.hashShort,
      hashLabel: b.hashLabel,
      hashFull: typeof p.booksSha256 === 'string' ? p.booksSha256 : null,
      link: typeof p.link === 'string' && p.link.startsWith('/') && !p.link.startsWith('//') ? p.link : null,
      received: fmtDateTime(a.created_at),
      receivedIso: isoOrNull(a.created_at),
    };
  });
}

function isoOrNull(t) {
  const ms = Date.parse(t ?? '');
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Rule rows for the rule list. `channels` = which delivery channels this server has keys for. */
export function ruleRows(rules = [], channels = { email: false, telegram: false }) {
  return rules.map((r) => ({
    id: String(r.id),
    kind: r.kind,
    label: RULE_KIND_LABEL[r.kind] ?? 'Unknown rule',
    summary: ruleSummary(r.kind, r.params ?? {}),
    delivery: deliverySummary(r.params ?? {}, channels),
    enabled: r.enabled === true,
    params: r.params ?? {},
  }));
}
