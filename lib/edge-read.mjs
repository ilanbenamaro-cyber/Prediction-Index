// lib/edge-read.mjs — the edge detail's reader (SERVER-ONLY). Same posture as screener-read.mjs:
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

const MAX_ID = 64; // ids are 16-hex in production; only bound the length (queries are parameterized)
const HISTORY_LIMIT = 200;

/**
 * Server-only. Throws on DB error. Returns
 * { edge, current: boolean, firstSeenAt, updatedAt, events } or null (unknown id).
 * A closed edge (no current row) is shown from its latest event's edge, which carries the books.
 */
export async function readEdge(id) {
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID) return null;
  const [cur, ev] = await Promise.all([
    db().from('edges_current').select('id, edge, first_seen_at, updated_at').eq('id', id).maybeSingle(),
    db().from('edge_events').select('seq, kind, at, edge').eq('edge_id', id).order('seq', { ascending: false }).limit(HISTORY_LIMIT),
  ]);
  if (cur.error) throw new Error(`edge-read: ${cur.error.message}`);
  if (ev.error) throw new Error(`edge-read: ${ev.error.message}`);
  const events = ev.data ?? [];
  if (!cur.data && events.length === 0) return null;
  if (cur.data) {
    return { edge: cur.data.edge, current: true, firstSeenAt: cur.data.first_seen_at, updatedAt: cur.data.updated_at, events };
  }
  // first seen = earliest 'opened' event (the 200-row history window may not reach it)
  const first = await db().from('edge_events').select('at').eq('edge_id', id).eq('kind', 'opened').order('seq', { ascending: true }).limit(1);
  if (first.error) throw new Error(`edge-read: ${first.error.message}`);
  const firstSeenAt = first.data?.[0]?.at ?? events[events.length - 1].at;
  return { edge: events[0].edge, current: false, firstSeenAt, updatedAt: events[0].at, events };
}
