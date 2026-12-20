'use client';
// components/zones/PendingMembers.tsx — org-admin approval panel (self-service invites, §7.2).
//
// SECURITY MODEL: every mutation here (approve/reject/rotate) is enforced by Postgres RLS
// (migrations 0012–0014: orgmem_update_admin, orgmem_delete_admin, ojc_select_admin,
// profiles_select_admin_pending, rpc rotate_org_join_code, rpc pending_member_emails). Showing the panel only to an
// admin is a COURTESY — it is NEVER the guard. A non-admin who somehow renders this panel (stale client state, forged
// prop) still cannot mutate anything: RLS returns zero rows / 42501 regardless of what the UI thinks.
//
// Bundle fix (2026-12-19): no Supabase client in the browser any more. The rail's Server Component reads the panel
// (lib/rail-membership.ts) and passes it as `data`; the mutations are Server Actions (app/(app)/org-actions.ts). The
// panel's rows live in the parent (WatchlistRows) so a change survives switching the scope toggle away and back.
import { useState } from 'react';
import { approveMember, rejectMember, rotateJoinCode, type OrgActionResult } from '@/app/(app)/org-actions';
import type { AdminPanelData } from '@/lib/rail-membership';
import { fmtDay } from '@/lib/fmt.mjs';

// Never show raw PostgREST / RPC text: the server logs the detail (with a ref), the panel shows plain copy.
const LOAD_FAILED = 'Couldn’t load pending members. Reload the page to try again.';
function mutationFailed(action: 'approve' | 'reject' | 'rotate', res: OrgActionResult): string {
  if (res.ok) return '';
  if (res.reason === 'not-permitted') return `${action} failed — not permitted?`;
  return `${action} failed: not permitted, or a temporary error. Reload and try again.${res.ref ? ` (ref ${res.ref})` : ''}`;
}
const THROWN = (action: 'approve' | 'reject' | 'rotate') => `${action} failed: not permitted, or a temporary error. Reload and try again.`;

function dashed(code: string): string {
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

export function PendingMembers({ orgId, data, onData }: {
  orgId: string;
  data: AdminPanelData;
  onData: (update: (prev: AdminPanelData) => AdminPanelData) => void;
}) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [rotateArmed, setRotateArmed] = useState(false);
  const [rotateBusy, setRotateBusy] = useState(false);
  const [rotateHint, setRotateHint] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);

  const setRowBusy = (userId: string, on: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(userId);
      else next.delete(userId);
      return next;
    });
  const dropRow = (userId: string) =>
    onData((prev) => (prev.kind === 'ready' ? { ...prev, pending: prev.pending.filter((r) => r.user_id !== userId) } : prev));

  async function decide(action: 'approve' | 'reject', userId: string) {
    setRowBusy(userId, true);
    setMutationError(null);
    try {
      const res = action === 'approve' ? await approveMember(orgId, userId) : await rejectMember(orgId, userId);
      if (!res.ok) {
        setMutationError(mutationFailed(action, res));
        return;
      }
      dropRow(userId);
    } catch {
      setMutationError(THROWN(action));
    } finally {
      setRowBusy(userId, false);
    }
  }

  // Two-step inline confirm — browser confirm() dialogs are banned in this repo. First click
  // arms (auto-disarms after 4s); second click fires the action (RLS answers 42501 server-side
  // for non-admins — this is the courtesy path, not the guard).
  function onRotateClick() {
    if (!rotateArmed) {
      setRotateArmed(true);
      setTimeout(() => setRotateArmed(false), 4000);
      return;
    }
    setRotateArmed(false);
    void doRotate();
  }

  async function doRotate() {
    if (data.kind !== 'ready') return;
    setRotateBusy(true);
    setMutationError(null);
    const wasExisting = data.joinCode != null;
    try {
      const res = await rotateJoinCode(orgId);
      if (!res.ok || !res.code) {
        setMutationError(res.ok ? 'rotate failed — not permitted?' : mutationFailed('rotate', res));
        return;
      }
      const code = res.code;
      onData((prev) => (prev.kind === 'ready' ? { ...prev, joinCode: { code, expiresAt: null } } : prev));
      setRotateHint(wasExisting ? 'previous code is dead' : null);
    } catch {
      setMutationError(THROWN('rotate'));
    } finally {
      setRotateBusy(false);
    }
  }

  if (data.kind === 'not-admin') return null;
  const joinCode = data.kind === 'ready' ? data.joinCode : null;
  const pending = data.kind === 'ready' ? data.pending : [];

  return (
    <div className="pm-panel" data-field="pending-panel">
      {data.kind === 'error' && (
        <div className="pm-err" data-field="pending-error">✗ {LOAD_FAILED}</div>
      )}
      {data.kind === 'ready' && (
        <>
          <div className="pm-row" data-field="join-code-row">
            <span className="label">JOIN CODE</span>
            {joinCode ? (
              <>
                <span data-field="join-code">
                  {dashed(joinCode.code)}
                  {joinCode.expiresAt ? ` · expires ${fmtDay(joinCode.expiresAt)}` : ''}
                </span>
                <button
                  type="button"
                  className="pm-act"
                  onClick={onRotateClick}
                  disabled={rotateBusy}
                  data-field="join-rotate"
                >
                  {rotateBusy ? 'rotating…' : rotateArmed ? 'CONFIRM ROTATE?' : 'ROTATE'}
                </button>
              </>
            ) : (
              <>
                <span data-field="join-code">none</span>
                <button
                  type="button"
                  className="pm-act"
                  onClick={onRotateClick}
                  disabled={rotateBusy}
                  data-field="join-rotate"
                >
                  {rotateBusy ? 'creating…' : rotateArmed ? 'CONFIRM ROTATE?' : 'CREATE'}
                </button>
              </>
            )}
            {rotateHint && <span className="faint">{rotateHint}</span>}
          </div>

          {mutationError && (
            <div className="pm-err" data-field="pending-mutation-error">✗ {mutationError}</div>
          )}

          {pending.length > 0 && (
            <>
              <div className="label" data-field="pending-header">PENDING — {pending.length}</div>
              {pending.map((r) => (
                <div className="pm-row" data-field="pending-row" key={r.user_id}>
                  <span className="pm-name">{r.display_name ?? '—'}</span>
                  <span className="pm-email faint">{r.email ?? '—'}</span>
                  <span className="pm-date">{fmtDay(r.created_at)}</span>
                  <button
                    type="button"
                    className="pm-act"
                    onClick={() => decide('approve', r.user_id)}
                    disabled={busy.has(r.user_id)}
                    data-field="pending-approve"
                  >
                    APPROVE
                  </button>
                  <button
                    type="button"
                    className="pm-act pm-act-danger"
                    onClick={() => decide('reject', r.user_id)}
                    disabled={busy.has(r.user_id)}
                    data-field="pending-reject"
                  >
                    REJECT
                  </button>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
