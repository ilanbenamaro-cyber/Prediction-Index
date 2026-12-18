// lib/edge-read.mjs — the edge detail's reader (SERVER-ONLY). Same posture as the other edge readers:
// deny-all RLS on the edge tables, so the only reader is the service role; 'server-only' keeps it
// out of client bundles. Returns null when the id has neither a current row nor any event (→ 404).

import 'server-only';
import { createClient } from '@supabase/supabase-js';

let _client = null;
function db() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('edge-read: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

import { HISTORY_LIMIT, capEvents } from './edge-format.mjs';
import { readCurrentRow } from './signal-log-store.mjs';

const MAX_ID = 64; // ids are 16-hex in production; only bound the length (queries are parameterized)
const CUR_COLS = 'id, edge, first_seen_at, updated_at';
const graceOf = (row) => ({ absentScans: Number(row?.absent_scans ?? 0) || 0, gaps: Number(row?.gaps ?? 0) || 0 });

/**
 * Server-only. Throws on DB error. Returns
 * { edge, current: boolean, firstSeenAt, updatedAt, events, olderOmitted, absentScans, gaps } or null (unknown id).
 * A closed edge (no current row) is shown from its latest event's edge, which carries the books.
 */
export async function readEdge(id) {
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID) return null;
  const [cur, ev] = await Promise.all([
    readCurrentRow(db(), 'edges_current', CUR_COLS, id),
    db().from('edge_events').select('seq, kind, at, edge').eq('edge_id', id).order('seq', { ascending: false }).limit(HISTORY_LIMIT + 1),
  ]);
  if (cur.error) throw new Error(`edge-read: ${cur.error.message}`);
  if (ev.error) throw new Error(`edge-read: ${ev.error.message}`);
  const { events, olderOmitted } = capEvents(ev.data);
  if (!cur.data && events.length === 0) return null;
  if (cur.data) {
    return { edge: cur.data.edge, current: true, firstSeenAt: cur.data.first_seen_at, updatedAt: cur.data.updated_at, events, olderOmitted, ...graceOf(cur.data) };
  }
  // first seen = earliest 'opened' event (the 200-row history window may not reach it)
  const first = await db().from('edge_events').select('at').eq('edge_id', id).eq('kind', 'opened').order('seq', { ascending: true }).limit(1);
  if (first.error) throw new Error(`edge-read: ${first.error.message}`);
  const firstSeenAt = first.data?.[0]?.at ?? events[events.length - 1].at;
  return { edge: events[0].edge, current: false, firstSeenAt, updatedAt: events[0].at, events, olderOmitted, absentScans: 0, gaps: 0 };
}

const MAX_SLUG = 200;

/**
 * Server-only. The CURRENT deadline-family screener edges of one Polymarket event, for the deadline_cdf view's
 * order-break links: [{ id, legIds }] (legIds = gamma market ids, the same ids as the record's derived.legs[].id).
 * Keyed on the edge's eventSlug because the market page is addressed by event slug and the stored record carries
 * no gamma event id. An edge without an eventSlug is simply not found (the break then shows as plain text).
 * Throws on DB error; the caller degrades to no links.
 */
export async function readDeadlineEdgesForEvent(eventSlug) {
  if (typeof eventSlug !== 'string' || eventSlug.length === 0 || eventSlug.length > MAX_SLUG) return [];
  const { data, error } = await db().from('edges_current').select('id, edge')
    .eq('edge->>family', 'deadline').eq('edge->>eventSlug', eventSlug).order('id');
  if (error) throw new Error(`edge-read: ${error.message}`);
  return (data ?? []).map((r) => ({ id: r.id, legIds: (r.edge?.legs ?? []).map((l) => String(l.marketId)) }));
}
