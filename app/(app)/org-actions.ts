'use server';
// app/(app)/org-actions.ts — the org-admin panel's mutations as Server Actions (bundle fix, 2026-12-19; they used to run
// in the browser through a Supabase client, which put supabase-js into /watchlist's first load).
//
// SECURITY MODEL (unchanged): Postgres RLS is the guard on every write (migrations 0012–0014: orgmem_update_admin,
// orgmem_delete_admin, rpc rotate_org_join_code). These actions run as the signed-in user through the cookie-bound
// server client with the anon key; a non-admin gets zero rows / 42501 whatever they send. Each action also checks the
// caller live (getUser(), fail-closed) like the other mutations, and rejects ids that are not UUIDs before any query.
// Results carry no database text: `notPermitted` (zero rows: RLS filtered the write) or `failed` with a ref
// (logged server-side by safeError).
import { createClient } from '@/lib/supabase/server';
import { safeError } from '@/lib/safe-error.mjs';

/** ok with the new join code (rotate), or not ok with a reason and, for 'failed', the server log ref. */
export type OrgActionResult = { ok: boolean; code?: string; reason?: 'not-permitted' | 'failed'; ref?: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

async function signedInClient() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  return error || !data?.user ? null : supabase;
}

function failed(e: unknown, context: string): OrgActionResult {
  return { ok: false, reason: 'failed', ref: safeError(e, context).ref };
}

/** Approve a pending member (status → active). */
export async function approveMember(orgId: string, userId: string): Promise<OrgActionResult> {
  if (!isUuid(orgId) || !isUuid(userId)) return { ok: false, reason: 'not-permitted' };
  try {
    const supabase = await signedInClient();
    if (!supabase) return { ok: false, reason: 'not-permitted' };
    const { data, error } = await supabase.from('org_membership').update({ status: 'active' }).eq('org_id', orgId).eq('user_id', userId).select();
    // zero rows = orgmem_update_admin filtered the write (not an admin, or targeting self): same answer as an error
    if (error || !data || data.length === 0) return { ok: false, reason: 'not-permitted' };
    return { ok: true };
  } catch (e) {
    return failed(e, 'approveMember');
  }
}

/** Reject a pending member (the membership row is deleted). */
export async function rejectMember(orgId: string, userId: string): Promise<OrgActionResult> {
  if (!isUuid(orgId) || !isUuid(userId)) return { ok: false, reason: 'not-permitted' };
  try {
    const supabase = await signedInClient();
    if (!supabase) return { ok: false, reason: 'not-permitted' };
    const { data, error } = await supabase.from('org_membership').delete().eq('org_id', orgId).eq('user_id', userId).select();
    if (error || !data || data.length === 0) return { ok: false, reason: 'not-permitted' };
    return { ok: true };
  } catch (e) {
    return failed(e, 'rejectMember');
  }
}

/** Create or rotate the org's join code; returns the new code. */
export async function rotateJoinCode(orgId: string): Promise<OrgActionResult> {
  if (!isUuid(orgId)) return { ok: false, reason: 'not-permitted' };
  try {
    const supabase = await signedInClient();
    if (!supabase) return { ok: false, reason: 'not-permitted' };
    const { data, error } = await supabase.rpc('rotate_org_join_code', { p_org: orgId });
    if (error) return failed(error, 'rotateJoinCode');
    if (!data || typeof data !== 'string') return { ok: false, reason: 'not-permitted' };
    return { ok: true, code: data };
  } catch (e) {
    return failed(e, 'rotateJoinCode');
  }
}
