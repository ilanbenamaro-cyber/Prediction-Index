// app/(gallery)/dev/gallery/alerts/empty/page.tsx — UI gallery: a first visit to /alerts, no rules and no alerts
// (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../../_lib/guard';
import { AppShell } from '../../_lib/views';
import { AlertsGalleryView } from '../../_lib/alerts-view';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <AlertsGalleryView variant="empty" />
    </AppShell>
  );
}
