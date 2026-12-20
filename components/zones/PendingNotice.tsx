// components/zones/PendingNotice.tsx — the pending MEMBER's banner (self-service invites, §7.3).
//
// Deliberately generic: a pending member cannot read the org's name (organizations has no
// RLS grant for them — RLS, not a UI choice), so this banner never says which org. We do not
// widen visibility just to make a friendlier message.
//
// Bundle fix (2026-12-19): no longer a client component that reads Supabase after mount. The rail's Server Component
// reads the caller's own pending rows (lib/rail-membership.ts, orgmem_select_self) and passes `pending`.
export function PendingNotice({ pending }: { pending: boolean }) {
  if (!pending) return null;
  return <div className="wl-pending-note" data-field="pending-notice">ORG ACCESS PENDING APPROVAL</div>;
}
