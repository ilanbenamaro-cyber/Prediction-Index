// lib/screener-read.mjs — the edge screener's reader (SERVER-ONLY).
//
// The edge tables have deny-all RLS (0017_edges.sql): the ONLY reader is the service role, so this
// module uses the service-role key and must NEVER be imported into client code ('server-only'
// enforces it at build time). Edge data is not per-tenant, so no firewall filter applies; the page
// sits behind the authenticated (app) layout. Pure helpers: lib/screener-format.mjs (client-safe).

import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { buildRows, readAllPages } from './screener-format.mjs';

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
  let data;
  try {
    // paged with a stable order: an unpaged read is silently cut at PostgREST's 1000-row cap
    data = await readAllPages((from, to) => db().from('edges_current').select('id, edge, updated_at').order('id').range(from, to));
  } catch (e) {
    throw new Error(`screener-read: ${e instanceof Error ? e.message : String(e)}`);
  }
  return buildRows(data, filters);
}
