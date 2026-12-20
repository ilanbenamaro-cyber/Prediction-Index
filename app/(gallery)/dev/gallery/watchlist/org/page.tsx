// app/(gallery)/dev/gallery/watchlist/org/page.tsx — UI gallery: the rail in an org view with the pending banner and the
// admin panel (fixtures only; 404 unless UI_GALLERY=on). FE P2-5: the accessibility walk covers the org controls.
import { requireGallery } from '../../_lib/guard';
import { AppShell, WatchlistOrgView } from '../../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <WatchlistOrgView />
    </AppShell>
  );
}
