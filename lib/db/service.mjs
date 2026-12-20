// lib/db/service.mjs — the ONE service-role Supabase client for server code (PR 3.2, CQ P2-2). It re-exports the
// pure PostgREST helpers (lib/db/postgrest.mjs: missing-schema predicates, offset and keyset pagers) so a store
// needs one import.
//
// SERVER-ONLY: the service-role key bypasses RLS. Never import this (or a module that imports it) into client
// code. The key is never NEXT_PUBLIC_, so it cannot be inlined into a browser bundle; serviceClient() throws
// without it. Operator scripts do NOT use this: they get guarded clients from scripts/operator-env.mjs.
// No 'server-only' import here: node --test and the operator scripts load the lib stores directly.
import { createClient } from '@supabase/supabase-js';

export * from './postgrest.mjs';

let _client = null;

/**
 * The process-wide service-role client (lazy singleton). `label` only names the caller in the
 * "not configured" error. Sessions are never persisted or refreshed (a service key has no session).
 * @param {string} [label]
 */
export function serviceClient(label = 'db') {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY; // server-only; never NEXT_PUBLIC_
  if (!url || !key) throw new Error(`${label}: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured`);
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}
