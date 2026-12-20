import 'server-only';
// lib/rail-membership.ts — the watchlist rail's org-membership reads, on the server (bundle fix, 2026-12-19).
//
// Before: PendingNotice and PendingMembers were client components that built a browser Supabase client and read
// org_membership / org_join_codes / profiles / rpc pending_member_emails after mount, which put supabase-js
// (~45 KB gzip) into /watchlist's first load. Now the rail's Server Component reads the same rows with the
// cookie-bound server client (anon key, the user's session: RLS is still the only guard, the queries are unchanged)
// and passes plain data down. The mutations moved to Server Actions (app/(app)/org-actions.ts).
//
// Fail closed, as before: no signed-in user or a failed membership read → no pending banner; a failed admin read →
// that org's panel shows the plain "couldn't load" copy (the detail goes to the server log with a ref).
import { safeError } from '@/lib/safe-error.mjs';

export interface PendingMemberRow {
  user_id: string;
  created_at: string;
  display_name: string | null;
  email: string | null;
}

/** One org's admin panel, as the rail renders it. 'not-admin' renders nothing (a courtesy: RLS is the guard). */
export type AdminPanelData =
  { kind: 'not-admin' } | { kind: 'error' } | { kind: 'ready'; pending: PendingMemberRow[]; joinCode: { code: string; expiresAt: string | null } | null };

export interface RailMembership {
  /** The caller has at least one pending org membership (the generic banner; it never names the org). */
  pending: boolean;
  /** Admin panel per org id. An org missing from the map renders as 'not-admin'; `fallback` covers every org when the
   *  caller's own membership could not be read (the old client showed the error panel in that case). */
  panels: Record<string, AdminPanelData>;
  fallback: AdminPanelData;
}

export const NO_MEMBERSHIP: RailMembership = Object.freeze({ pending: false, panels: {}, fallback: { kind: 'not-admin' as const } });

/** The narrow slice of a Supabase client this module uses (the server client, or a fake in tests). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any };

function failed(detail: unknown, context: string): AdminPanelData {
  safeError(detail instanceof Error ? detail : new Error(JSON.stringify(detail)), `rail-membership ${context}`);
  return { kind: 'error' };
}

/** One admin org: pending members (+ display name and login email) and the join code. */
async function readAdminPanel(db: Db, orgId: string): Promise<AdminPanelData> {
  try {
    const [pendingRes, joinRes] = await Promise.all([
      db.from('org_membership').select('user_id, created_at').eq('org_id', orgId).eq('status', 'pending'),
      db.from('org_join_codes').select('code, expires_at').eq('org_id', orgId).maybeSingle(),
    ]);
    if (pendingRes.error) return failed(pendingRes.error, 'pending');
    if (joinRes.error) return failed(joinRes.error, 'join code');
    const rows = (pendingRes.data ?? []) as Array<{ user_id: string; created_at: string }>;
    const ids = rows.map((r) => r.user_id);
    let nameById = new Map<string, string | null>();
    let emailById = new Map<string, string | null>();
    if (ids.length > 0) {
      // display_name: admin-only read via profiles_select_admin_pending. email: the LOGIN email from auth.users via
      // rpc pending_member_emails (admin-only, zero rows for anyone else). A missing row renders as —.
      const [profRes, emailRes] = await Promise.all([
        db.from('profiles').select('id, display_name').in('id', ids),
        db.rpc('pending_member_emails', { p_org: orgId }),
      ]);
      if (profRes.error) return failed(profRes.error, 'profiles');
      if (emailRes.error) return failed(emailRes.error, 'emails');
      nameById = new Map(((profRes.data ?? []) as Array<{ id: string; display_name: string | null }>).map((p) => [p.id, p.display_name]));
      emailById = new Map(((emailRes.data ?? []) as Array<{ user_id: string; email: string | null }>).map((e) => [e.user_id, e.email]));
    }
    const join = joinRes.data as { code: string; expires_at: string | null } | null;
    return {
      kind: 'ready',
      pending: rows.map((r) => ({
        user_id: r.user_id,
        created_at: r.created_at,
        display_name: nameById.get(r.user_id) ?? null,
        email: emailById.get(r.user_id) ?? null,
      })),
      joinCode: join ? { code: join.code, expiresAt: join.expires_at } : null,
    };
  } catch (e) {
    return failed(e, 'admin panel');
  }
}

/**
 * The caller's org-membership view for the rail. `uid` comes from the verified session (lib/auth/session.ts); every
 * read runs as that user under RLS (orgmem_select_self, orgmem_select_admin, ojc_select_admin,
 * profiles_select_admin_pending, pending_member_emails), so a non-admin gets zero rows whatever this code asks for.
 */
export async function readRailMembership(db: Db, uid: string | null | undefined): Promise<RailMembership> {
  if (!uid) return NO_MEMBERSHIP;
  try {
    const { data, error } = await db.from('org_membership').select('org_id, role, status').eq('user_id', uid);
    if (error) return { pending: false, panels: {}, fallback: failed(error, 'own membership') };
    const own = (data ?? []) as Array<{ org_id: string; role: string; status: string }>;
    const adminOrgs = own.filter((m) => m.role === 'admin' && m.status === 'active').map((m) => m.org_id);
    const panels: Record<string, AdminPanelData> = {};
    await Promise.all(
      adminOrgs.map(async (orgId) => {
        panels[orgId] = await readAdminPanel(db, orgId);
      }),
    );
    return { pending: own.some((m) => m.status === 'pending'), panels, fallback: { kind: 'not-admin' } };
  } catch (e) {
    return { pending: false, panels: {}, fallback: failed(e, 'own membership') };
  }
}

/** The panel for one org (the fallback when the org has no entry). */
export function panelFor(m: RailMembership, orgId: string): AdminPanelData {
  return m.panels[orgId] ?? m.fallback;
}
