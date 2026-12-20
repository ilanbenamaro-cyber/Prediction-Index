// app/(gallery)/dev/gallery/markets/page.tsx — UI gallery: the markets landing (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, MarketsLandingView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <MarketsLandingView />
    </AppShell>
  );
}
