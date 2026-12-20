// components/zones/WatchlistRail.tsx — Zone 1 (watchlist rail), 2c.2.
//
// A Server Component: it fetches the caller's visible watchlist (lib/watchlist
// .listVisible — RLS-scoped) then reads the scan data for EXACTLY those markets
// (lib/market-scan.readScan — service-role, but bounded to the visible ids: the
// firewall). The cache is the ONLY source — no /api/market fan-out, no resolution
// probe; the authoritative probed serve stays in Zone 2 for the selected market.
//
// The data fetch lives in an async child under <Suspense> so the shell streams a
// skeleton first (the real "loading" state). Empty + error are explicit, never a crash.
import { Suspense } from 'react';
import { createClient } from '@/lib/supabase/server';
import { listVisible } from '@/lib/watchlist.mjs';
import { readScan } from '@/lib/market-scan.mjs';
import { getSessionUser } from '@/lib/auth/session';
import { NO_MEMBERSHIP, readRailMembership, type RailMembership } from '@/lib/rail-membership';
import { WatchlistRows, type ScanRow } from './WatchlistRows';

export function WatchlistRail({ orgs = [] }: { orgs?: Array<{ id: string; name: string }> }) {
  return (
    <RailFrame>
      <Suspense fallback={<RailSkeleton />}>
        <RailData orgs={orgs} />
      </Suspense>
    </RailFrame>
  );
}

/** The rail's chrome; the UI gallery (PR 5.0) puts fixture WatchlistRows in it. */
export function RailFrame({ children }: { children: React.ReactNode }) {
  return (
    <aside className="rail" data-zone="rail">
      <div className="zone-head">Watchlist</div>
      {children}
    </aside>
  );
}

async function RailData({ orgs }: { orgs: Array<{ id: string; name: string }> }) {
  let rows: ScanRow[];
  let membership: RailMembership;
  try {
    const supabase = await createClient();
    // the org-membership reads (pending banner, admin panels) run beside the watchlist read; they fail closed on
    // their own (lib/rail-membership.ts never throws), so they cannot turn the rail into its error state
    const [visible, m] = await Promise.all([
      listVisible(supabase), // RLS-scoped union view
      getSessionUser()
        .then((u) => readRailMembership(supabase, u?.id))
        .catch((e) => {
          console.error('[watchlist-rail] membership read failed:', e);
          return NO_MEMBERSHIP;
        }),
    ]);
    membership = m;
    rows = (await readScan(visible)) as ScanRow[]; // bounded to visible ids (firewall)
  } catch (err) {
    // Surface, never swallow: log server-side, render an explicit error state.
    console.error('[watchlist-rail] scan read failed:', err);
    return (
      <div className="empty wl-error" data-zone="rail-error">
        Couldn’t load your watchlist.<br />Retry shortly.
      </div>
    );
  }

  // ALWAYS mount WatchlistRows, even with zero rows: it owns the org-membership UI
  // (Personal/Org toggle, the pending-approval banner, the admin approval panel), and
  // a brand-new pending/invited user by definition has an empty watchlist. An early
  // empty-state return here silently hid all of that (found by browser verification).
  // WatchlistRows renders the onboarding empty state itself when rows is empty.
  return <WatchlistRows rows={rows} orgs={orgs} membership={membership} />;
}

export function RailSkeleton() {
  return (
    <ul className="wl-list" data-zone="rail-skeleton" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <li key={i} className="wl-row wl-skel">
          <div className="wl-skel-bar wl-skel-title" />
          <div className="wl-skel-bar wl-skel-data" />
        </li>
      ))}
    </ul>
  );
}
