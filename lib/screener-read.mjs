// lib/screener-read.mjs — the edge screener's reader (SERVER-ONLY I/O + pure helpers).
//
// The edge tables have deny-all RLS (0017_edges.sql): the ONLY reader is the service role, so
// readScreener() uses the service-role key and must NEVER be imported into client code (same
// fence as lib/market-scan.mjs). Edge data is not per-tenant, so no firewall filter applies; the
// page sits behind the authenticated (app) layout.
//
// Everything above readScreener() is PURE (no env, no I/O) so it is unit-testable.
// The Edge has no event title, so the "event" column is the common word-prefix of the legs'
// questions (first leg's question when there is no shared prefix).

import { createClient } from '@supabase/supabase-js';

const FAMILIES = ['deadline', 'threshold', 'exclusive'];
const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean);

function commonPrefixWords(questions) {
  const ws = questions.map(words);
  if (!ws.length) return [];
  const out = [];
  for (let i = 0; i < ws[0].length; i++) {
    if (ws.every((w) => w[i] === ws[0][i])) out.push(ws[0][i]); else break;
  }
  return out;
}

export function eventTitle(legs) {
  const qs = legs.map((l) => l.question);
  const p = commonPrefixWords(qs).join(' ');
  return p || (qs[0] ?? '');
}

/** Per-leg distinguishing label: the question minus the shared prefix (full question if nothing is left). */
export function legLabels(legs) {
  const qs = legs.map((l) => l.question);
  const n = commonPrefixWords(qs).length;
  return qs.map((q) => { const rest = words(q).slice(n).join(' '); return rest || q; });
}

/** "YES June 30? + NO March 31?" — side + distinguishing label per leg. */
export function tradeText(edge) {
  const labels = legLabels(edge.legs);
  return edge.legs.map((l, i) => `${l.side} ${labels[i]}`).join(' + ');
}

export function fmtAge(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—';
  if (sec < 90) return `${Math.max(0, Math.round(sec))}s`;
  if (sec < 5400) return `${Math.round(sec / 60)}m`;
  return `${Math.round(sec / 3600)}h`;
}

export function toRow(edge, nowMs = Date.now()) {
  const t = Date.parse(edge.computedAt);
  return {
    id: edge.id,
    family: edge.family,
    event: eventTitle(edge.legs),
    trade: tradeText(edge),
    netPerShare: edge.netPerShare,
    annualized: edge.annualized,
    sizeUsd: edge.shares * edge.perShareCost,
    daysToResolution: edge.daysToResolution,
    ageSec: Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 1000)) : null,
    tradable: edge.tradable,
    reason: edge.reason,
    href: `/edge/${edge.id}`,
  };
}

export function filterRows(rows, { family, minNetCents, minSizeUsd, withinDays, includeUntradable } = {}) {
  return rows.filter((r) => {
    if (!includeUntradable && !r.tradable) return false;
    if (family && r.family !== family) return false;
    if (minNetCents != null && r.netPerShare * 100 < minNetCents) return false;
    if (minSizeUsd != null && r.sizeUsd < minSizeUsd) return false;
    if (withinDays != null && (r.daysToResolution == null || r.daysToResolution > withinDays)) return false;
    return true;
  });
}

/** netPerShare desc; untradable always after tradable. */
export function sortRows(rows) {
  return [...rows].sort((a, b) => (Number(b.tradable) - Number(a.tradable)) || (b.netPerShare - a.netPerShare));
}

export function buildRows(dbRows, filters = {}, nowMs = Date.now()) {
  let scannedAt = null;
  for (const r of dbRows) if (r.updated_at && (!scannedAt || Date.parse(r.updated_at) > Date.parse(scannedAt))) scannedAt = r.updated_at;
  const rows = sortRows(filterRows(dbRows.map((r) => toRow(r.edge, nowMs)), filters));
  return { rows, scannedAt: scannedAt ? new Date(scannedAt).toISOString() : null };
}

/** URL search params → filters. Strict: unknown/invalid values are dropped. */
export function parseParams(sp = {}) {
  const num = (v) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && n >= 0 ? n : undefined; };
  const f = {};
  if (FAMILIES.includes(sp.family)) f.family = sp.family;
  const m = num(sp.min); if (m !== undefined) f.minNetCents = m;
  const s = num(sp.size); if (s !== undefined) f.minSizeUsd = s;
  const d = num(sp.days); if (d !== undefined) f.withinDays = d;
  if (sp.all === '1') f.includeUntradable = true;
  return f;
}

let _client = null;
function db() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('screener-read: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

/** Server-only. Throws on DB error (the page renders an honest error state). */
export async function readScreener(filters = {}) {
  const { data, error } = await db().from('edges_current').select('id, edge, updated_at');
  if (error) throw new Error(`screener-read: ${error.message}`);
  return buildRows(data ?? [], filters);
}
