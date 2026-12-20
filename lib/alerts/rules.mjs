// lib/alerts/rules.mjs — Alerts v1 (plan 6.2): rule kinds, their params, and the PURE matching of a run's results
// against the enabled rules. No I/O, no clock (callers pass nowMs). The runner (lib/alerts/run.mjs) reads rules and
// writes the outbox; the crons call it at the end of /api/scan (edge, signal, order_break), /api/score (scored) and
// /api/snapshot (move).
//
// THE predicate (alertable): an alert fires only for a payload that is tradable (D28: `tradable === true`, the same
// field the screener and the record read), fresh (lib/staleness.mjs: a quote older than 3 min is never tradable) and
// present this scan (absentScans 0: an id kept current through the close grace, 2.1, never alerts). Scan matches come
// only from the scan's own `next` map (ids present now), and the predicate re-checks all three anyway.
//
// Dedupe: one outbox row per (rule, dedupe key); the key is the signal id + the EVENT:
//   edge / signal / order_break: `open@<first_seen_at>` of the current open episode (edges_current /
//     calibration_current.first_seen_at, the DB's value, read back after the write for ids opened this scan), so a
//     signal alerts once per episode, again only after it closed and reopened;
//   scored: `score@<signal_scores.id>`; move: `snap@<date>T<hour>` of the capture that moved.

import { isStale } from '../staleness.mjs';
import { valueUsdOf } from '../../core/record/value.js';

export const RULE_KINDS = Object.freeze(['edge', 'signal', 'order_break', 'move', 'scored']);
/** Which cron evaluates each kind. */
export const RULE_SOURCE = Object.freeze({ edge: 'scan', signal: 'scan', order_break: 'scan', move: 'snapshot', scored: 'score' });
export const KINDS_OF_SOURCE = Object.freeze({
  scan: Object.freeze(['edge', 'signal', 'order_break']),
  score: Object.freeze(['scored']),
  snapshot: Object.freeze(['move']),
});

/** Numeric params per kind: bounds and the form's default. */
export const PARAM_SPECS = Object.freeze({
  edge: Object.freeze({ minNetUsd: { min: 1, max: 1_000_000, default: 5 }, minAnnualPct: { min: 0, max: 100_000, default: 4 } }),
  signal: Object.freeze({ minEvUsd: { min: 1, max: 1_000_000, default: 1 } }),
  order_break: Object.freeze({ minNetUsd: { min: 1, max: 1_000_000, default: 1 } }),
  move: Object.freeze({ minPp: { min: 0.5, max: 100, default: 5 } }),
  scored: Object.freeze({}),
});
/** A Telegram chat id: digits, optionally negative (groups). */
export const TELEGRAM_CHAT_RE = /^-?\d{1,20}$/;
/** Rules a user may keep (the form refuses more; the runner reads at most RULES_READ_CAP enabled rules a run). */
export const MAX_RULES_PER_USER = 20;

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const truthy = (v) => v === true || v === 'on' || v === 'true' || v === '1';

/**
 * Validate a rule's params (from a form or a stored row). Unknown keys are dropped; a missing number takes its default.
 * @param {string} kind
 * @param {Record<string, unknown> | null | undefined} raw
 * @returns {{ ok: true, params: Record<string, any> } | { ok: false, errors: string[] }}
 */
export function parseRuleParams(kind, raw) {
  const spec = PARAM_SPECS[kind];
  if (!spec) return { ok: false, errors: [`unknown rule kind "${kind}"`] };
  const src = isObj(raw) ? raw : {};
  const errors = [];
  /** @type {Record<string, any>} */
  const params = {};
  for (const [name, s] of Object.entries(spec)) {
    const v = src[name];
    if (v === undefined || v === null || String(v).trim() === '') {
      params[name] = s.default;
      continue;
    }
    const n = Number(String(v).trim());
    if (!Number.isFinite(n) || n < s.min || n > s.max) errors.push(`${name} must be a number from ${s.min} to ${s.max}`);
    else params[name] = n;
  }
  params.email = truthy(src.email);
  const chat = src.telegramChatId == null ? '' : String(src.telegramChatId).trim();
  if (chat && !TELEGRAM_CHAT_RE.test(chat)) errors.push('telegramChatId must be a Telegram chat id (digits)');
  params.telegramChatId = chat || null;
  return errors.length ? { ok: false, errors } : { ok: true, params };
}

/** A stored rule usable by the matcher, or null (unknown kind / bad params / disabled). */
export function usableRule(row) {
  if (!row || row.enabled !== true || !RULE_KINDS.includes(row.kind) || typeof row.id !== 'string' || typeof row.user_id !== 'string') return null;
  const p = parseRuleParams(row.kind, row.params);
  return p.ok ? { id: row.id, userId: row.user_id, kind: row.kind, params: p.params } : null;
}

/**
 * THE alert predicate: tradable, fresh at nowMs, present this scan.
 * @param {{ tradable?: boolean, computedAt?: string } | null | undefined} payload
 * @param {{ nowMs: number, absentScans?: number }} ctx
 */
export function alertable(payload, { nowMs, absentScans = 0 }) {
  return !!payload && payload.tradable === true && !isStale(payload.computedAt, nowMs) && !(Number(absentScans) > 0);
}

/** ISO of a timestamp (normalizes the DB's "+00:00" and JS's "Z"), or null. */
export function isoOf(t) {
  const ms = Date.parse(t ?? '');
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const pctOf = (annualized) => (Number.isFinite(annualized) ? annualized * 100 : null);

/** Does this edge clear an edge / order_break rule's money thresholds? (annualized unknown fails a Y > 0 floor) */
export function edgeClears(rule, edge) {
  if (!(Number(edge.net) >= rule.params.minNetUsd)) return false;
  if (rule.kind === 'edge' && rule.params.minAnnualPct > 0) {
    const pct = pctOf(edge.annualized);
    if (pct === null || pct < rule.params.minAnnualPct) return false;
  }
  return true;
}

/** Does this calibration signal clear a signal rule? (value = evPerShare × shares, core/record/value.js) */
export const signalClears = (rule, sig) => Number(valueUsdOf(sig)) >= rule.params.minEvUsd;

const short = (s, n = 160) => (typeof s === 'string' && s.trim() ? (s.trim().length > n ? `${s.trim().slice(0, n - 1)}…` : s.trim()) : null);
const legsTitle = (edge) => short(edge.eventTitle) ?? short(edge.legs?.[0]?.question) ?? 'Guaranteed edge';

/** The outbox payload for an edge (edge and order_break rules). */
export function edgePayload(edge, ruleKind, episode) {
  return {
    v: 1,
    rule: ruleKind,
    title: legsTitle(edge),
    family: edge.family ?? null,
    legs: Array.isArray(edge.legs) ? edge.legs.length : null,
    net: edge.net,
    annualized: Number.isFinite(edge.annualized) ? edge.annualized : null,
    shares: edge.shares,
    perShareCost: edge.perShareCost ?? null,
    ...(ruleKind === 'order_break' ? { watched: edge.eventSlug ?? null } : {}),
    asOf: edge.computedAt,
    booksSha256: edge.booksSha256 ?? null,
    link: `/edge/${encodeURIComponent(edge.id)}`,
    event: `open@${episode}`,
  };
}

/** The outbox payload for a calibration signal. */
export function signalPayload(sig, episode) {
  return {
    v: 1,
    rule: 'signal',
    title: short(sig.question) ?? short(sig.eventTitle) ?? 'Statistical signal',
    side: sig.side ?? null,
    evUsd: valueUsdOf(sig),
    ask: sig.ask ?? null,
    shares: sig.shares,
    marketId: String(sig.marketId),
    asOf: sig.computedAt,
    booksSha256: sig.booksSha256 ?? null,
    link: `/calibration/${encodeURIComponent(String(sig.marketId))}`,
    event: `open@${episode}`,
  };
}

/**
 * Scan matches, before the episode is known for ids opened this scan.
 * @param {{ rules: ReturnType<typeof usableRule>[], edges?: Map<string, any>, signals?: Map<string, any>,
 *           watchByUser?: Map<string, Set<string>>, nowMs: number }} a
 *   watchByUser: user id -> the market ids on their personal or org watchlists (order_break only)
 * @returns {{ rule: any, kind: string, item: any }[]} kind: 'edge' | 'calibration'
 */
export function scanCandidates({ rules, edges = new Map(), signals = new Map(), watchByUser = new Map(), nowMs }) {
  const out = [];
  const live = (rules ?? []).filter(Boolean);
  const edgeRules = live.filter((r) => r.kind === 'edge' || r.kind === 'order_break');
  const sigRules = live.filter((r) => r.kind === 'signal');
  if (edgeRules.length) {
    for (const e of edges.values()) {
      if (!alertable(e, { nowMs })) continue;
      for (const r of edgeRules) {
        if (!edgeClears(r, e)) continue;
        if (r.kind === 'order_break') {
          if (e.family !== 'deadline' || !e.eventSlug || !watchByUser.get(r.userId)?.has(String(e.eventSlug))) continue;
        }
        out.push({ rule: r, kind: 'edge', item: e });
      }
    }
  }
  if (sigRules.length) {
    for (const s of signals.values()) {
      if (!alertable(s, { nowMs })) continue;
      for (const r of sigRules) if (signalClears(r, s)) out.push({ rule: r, kind: 'calibration', item: s });
    }
  }
  return out;
}

/**
 * Outbox rows from scan candidates. `episodeOf(kind, id)` = the current open episode's first_seen_at (ISO) or null
 * (unknown: the candidate is skipped, counted in `skipped`).
 * @returns {{ rows: any[], skipped: number }}
 */
export function scanRows(candidates, episodeOf) {
  const rows = [];
  let skipped = 0;
  for (const c of candidates) {
    const episode = isoOf(episodeOf(c.kind, c.item.id));
    if (!episode) {
      skipped++;
      continue;
    }
    const payload = c.kind === 'edge' ? edgePayload(c.item, c.rule.kind, episode) : signalPayload(c.item, episode);
    rows.push({
      user_id: c.rule.userId,
      rule_id: c.rule.id,
      dedupe_key: `${c.item.id}|open@${episode}`,
      signal_id: String(c.item.id),
      signal_kind: c.kind,
      payload,
    });
  }
  return { rows, skipped };
}

/**
 * Score rows -> outbox rows for `scored` rules. Only rows the run inserted, basis 'qualified' (the counted record,
 * D35) and status scored or void (an excluded row is not a result).
 * @param {{ rules: any[], scores: { id: number, kind: string, signalId: string, basis: string, status: string,
 *           pnl?: number|null, won?: boolean|null, resolutionSha256?: string|null, title?: string|null }[], nowIso: string }} a
 */
export function scoreRows({ rules, scores, nowIso }) {
  const live = (rules ?? []).filter((r) => r && r.kind === 'scored');
  const rows = [];
  if (!live.length) return rows;
  for (const s of scores ?? []) {
    if (s.basis !== 'qualified' || !(s.status === 'scored' || s.status === 'void') || !Number.isFinite(Number(s.id))) continue;
    const kind = s.kind === 'calibration' ? 'calibration' : 'edge';
    for (const r of live) {
      rows.push({
        user_id: r.userId,
        rule_id: r.id,
        dedupe_key: `${s.signalId}|score@${Number(s.id)}`,
        signal_id: String(s.signalId),
        signal_kind: 'score',
        payload: {
          v: 1,
          rule: 'scored',
          title: short(s.title) ?? (kind === 'edge' ? 'Guaranteed edge' : 'Statistical signal'),
          signalKind: kind,
          status: s.status,
          pnl: s.status === 'scored' && Number.isFinite(s.pnl) ? s.pnl : null,
          won: s.status === 'scored' ? (s.won ?? null) : null,
          asOf: nowIso,
          booksSha256: s.resolutionSha256 ?? null,
          link: `/track-record?kind=${kind === 'edge' ? 'guaranteed' : 'statistical'}`,
          event: `score@${Number(s.id)}`,
        },
      });
    }
  }
  return rows;
}

/** Headline probability of a history row (binary: probability; categorical / deadline: dominant_prob), or null. */
export function headlineProb(row) {
  const p = row?.probability ?? row?.dominant_prob;
  const n = p == null ? NaN : Number(p);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
}

/** Same series? Same kind, and for a named headline the same outcome (a switched leader is not a move). */
const comparable = (a, b) => a.kind === b.kind && (a.dominant_outcome ?? null) === (b.dominant_outcome ?? null);

/**
 * Watchlist moves at the end of a snapshot run. `pairs` = per market the capture written THIS run (`cur`) and the
 * previous cron capture (`prev`), plus whether the market is open. A move fires only for a fresh capture (written by
 * this run), an open market, two comparable probabilities, and |Δ| >= minPp. `watchByUser` limits each rule to the
 * user's own watched markets.
 * @param {{ rules: any[], pairs: Map<string, { cur: any, prev: any, open: boolean, title?: string|null }>,
 *           watchByUser: Map<string, Set<string>>, runStartedAt: string }} a
 */
export function moveRows({ rules, pairs, watchByUser, runStartedAt }) {
  const live = (rules ?? []).filter((r) => r && r.kind === 'move');
  const rows = [];
  const startMs = Date.parse(runStartedAt);
  for (const r of live) {
    const watched = watchByUser.get(r.userId);
    if (!watched) continue;
    for (const id of watched) {
      const pr = pairs.get(id);
      if (!pr || !pr.open || !pr.cur || !pr.prev) continue;
      if (!(Date.parse(pr.cur.created_at) >= startMs)) continue; // not this run's capture: never alert a stale price
      if (!comparable(pr.cur, pr.prev)) continue;
      const a = headlineProb(pr.prev),
        b = headlineProb(pr.cur);
      if (a === null || b === null) continue;
      const pp = (b - a) * 100;
      if (Math.abs(pp) + 1e-9 < r.params.minPp) continue;
      const capture = `${pr.cur.snapshot_date}T${String(pr.cur.snapshot_hour).padStart(2, '0')}`;
      rows.push({
        user_id: r.userId,
        rule_id: r.id,
        dedupe_key: `${id}|snap@${capture}`,
        signal_id: id,
        signal_kind: 'market',
        payload: {
          v: 1,
          rule: 'move',
          title: short(pr.title) ?? id,
          outcome: pr.cur.dominant_outcome ?? null,
          from: a,
          to: b,
          pp: Math.round(pp * 10) / 10,
          sinceCapture: `${pr.prev.snapshot_date}T${String(pr.prev.snapshot_hour).padStart(2, '0')}`,
          asOf: isoOf(pr.cur.created_at),
          booksSha256: pr.cur.raw_sha256 ?? null,
          link: `/markets?m=${encodeURIComponent(id)}`,
          event: `snap@${capture}`,
        },
      });
    }
  }
  return rows;
}
