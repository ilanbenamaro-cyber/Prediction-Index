// app/(gallery)/dev/gallery/watchlist/page.tsx — UI gallery: the watchlist rail beside a market (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, WatchlistView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <WatchlistView />
    </AppShell>
  );
}
