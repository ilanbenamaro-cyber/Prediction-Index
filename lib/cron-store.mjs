// lib/cron-store.mjs — cron lease + heartbeat storage (SERVER-ONLY, service-role key; migration 0026).
// Never import into client code. cron_heartbeat / cron_lease are deny-all RLS, service role only.
//
// Every call throws on error. An error whose schema object is missing (0026 not applied) carries
// `missing = true`, so lib/cron-run.mjs can degrade (run with no lease) instead of failing the cron.

import { createClient } from '@supabase/supabase-js';

let _client = null;
function db() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY; // server-only; never NEXT_PUBLIC_
  if (!url || !key) throw new Error('cron-store: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  _client = createClient(url, key, { auth: { persistSession: false } });
  return _client;
}

// PostgREST: PGRST202 function not found, PGRST205 table not found; Postgres: 42883 undefined function, 42P01 undefined table.
export const MISSING_SCHEMA_CODES = Object.freeze(['PGRST202', 'PGRST205', '42883', '42P01']);

/** True when a PostgREST/Postgres error means the 0026 object does not exist. Pure. */
export function isMissingSchemaError(error) {
  return !!error && MISSING_SCHEMA_CODES.includes(error.code);
}

function fail(what, error) {
  const e = new Error(`cron-store ${what}: ${error.message}`);
  e.code = error.code;
  e.missing = isMissingSchemaError(error);
  throw e;
}

/** acquire_lease RPC: true iff `holder` now holds `key` for `ttlS` seconds. */
export async function acquireLease(key, holder, ttlS) {
  const { data, error } = await db().rpc('acquire_lease', { p_job: key, p_holder: holder, p_ttl_s: ttlS });
  if (error) fail('acquire_lease', error);
  if (typeof data !== 'boolean') throw new Error(`cron-store acquire_lease: non-boolean result ${JSON.stringify(data)}`);
  return data;
}

/** release_lease RPC: true iff `holder` held `key` (and it is now released). */
export async function releaseLease(key, holder) {
  const { data, error } = await db().rpc('release_lease', { p_job: key, p_holder: holder });
  if (error) fail('release_lease', error);
  return data === true;
}

/** Upsert one heartbeat row; only the columns present in `row` change (an omitted last_ok is preserved). */
export async function writeHeartbeat(row) {
  const { error } = await db().from('cron_heartbeat').upsert(row, { onConflict: 'job' });
  if (error) fail('cron_heartbeat upsert', error);
}

/** /api/health inputs: every heartbeat's last_ok and the universe pointer's refreshed_at. */
export async function readHealthInputs() {
  const client = db();
  const [hb, uni] = await Promise.all([
    client.from('cron_heartbeat').select('job,last_ok'),
    client.from('scan_universe').select('refreshed_at').eq('id', 1).maybeSingle(),
  ]);
  if (hb.error) fail('cron_heartbeat read', hb.error);
  if (uni.error) fail('scan_universe read', uni.error);
  return { rows: hb.data ?? [], universeRefreshedAt: uni.data?.refreshed_at ?? null };
}

export const CRON_STORE = Object.freeze({ acquireLease, releaseLease, writeHeartbeat });
