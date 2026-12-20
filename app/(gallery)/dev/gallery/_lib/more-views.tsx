// app/(gallery)/dev/gallery/_lib/more-views.tsx — UI gallery views added by the audit closure (2026-12-19), split from
// views.tsx (600-line cap): the org-scoped watchlist rail (FE P2-5) and the password reset forms (SEC S-12). Fixtures
// only; re-exported by views.tsx so the pages and test/ui-gallery.test.js import one module.
import { watchlistFixture, marketFixture, marketOppsFixture } from '@/test/fixtures/gallery/index.mjs';
import { MarketView as SharedMarketView } from '@/components/market/MarketView';
import { RailFrame } from '@/components/zones/WatchlistRail';
import { WatchlistRows, type ScanRow } from '@/components/zones/WatchlistRows';
import { ResetRequestForm } from '@/app/(auth)/reset-password/ResetRequestForm';
import { UpdatePasswordForm } from '@/app/(auth)/reset-password/update/UpdatePasswordForm';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** FE P2-5: the rail in an org view (two orgs, so the scope select shows), with the pending banner and an admin's
 *  panel (join code, two pending members) from fixtures, so the accessibility walk covers the org controls. */
export function WatchlistOrgView() {
  const desk = '00000000-0000-4000-8000-00000000d001';
  const research = '00000000-0000-4000-8000-00000000d002';
  const rows = (watchlistFixture(Date.now()) as ScanRow[]).map((r, i) =>
    i < 2 ? { ...r, scopes: ['personal', 'org'] as ScanRow['scopes'], org_id: desk, org_ids: [desk] } : r,
  );
  const membership = {
    pending: true,
    fallback: { kind: 'not-admin' as const },
    panels: {
      [desk]: {
        kind: 'ready' as const,
        joinCode: { code: 'K7QM4XNP2RTA', expiresAt: '2027-01-15T00:00:00Z' },
        pending: [
          { user_id: '00000000-0000-4000-8000-0000000000a1', created_at: '2026-12-17T09:30:00Z', display_name: 'Sam Ortega', email: 'sam@example.test' },
          { user_id: '00000000-0000-4000-8000-0000000000a2', created_at: '2026-12-18T16:05:00Z', display_name: null, email: null },
        ],
      },
    },
  };
  const m = marketFixture('categorical')!;
  return (
    <div className="wl-split">
      <RailFrame>
        <WatchlistRows
          rows={rows}
          orgs={[
            { id: desk, name: 'Desk' },
            { id: research, name: 'Research' },
          ]}
          membership={membership}
          initialOrgId={desk}
        />
      </RailFrame>
      <section className="detail" data-zone="detail">
        <SharedMarketView
          slug="gallery-categorical"
          detail={m as any}
          opps={marketOppsFixture('categorical') as any}
          retryHref="/watchlist?m=gallery-categorical"
        />
      </section>
    </div>
  );
}

/** SEC S-12: the reset request form, and the new-password form in its signed-in (recovery session) state. */
export const ResetRequestView = ResetRequestForm;
export function ResetUpdateView() {
  return <UpdatePasswordForm code={null} signedIn />;
}
