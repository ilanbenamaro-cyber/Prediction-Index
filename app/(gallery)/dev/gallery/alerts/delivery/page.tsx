// app/(gallery)/dev/gallery/alerts/delivery/page.tsx — UI gallery: the rule editor with email and Telegram keys present
// (delivery options shown) and a refused-action notice (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../../_lib/guard';
import { AppShell } from '../../_lib/views';
import { AlertsGalleryView } from '../../_lib/alerts-view';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <AlertsGalleryView variant="delivery" />
    </AppShell>
  );
}
