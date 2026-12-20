// app/(gallery)/dev/gallery/alerts/page.tsx — UI gallery: the alerts inbox and rule editor (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell } from '../_lib/views';
import { AlertsGalleryView } from '../_lib/alerts-view';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <AlertsGalleryView />
    </AppShell>
  );
}
