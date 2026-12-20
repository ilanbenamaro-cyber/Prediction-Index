// app/(gallery)/dev/gallery/track-record/page.tsx — UI gallery: the track record (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, TrackRecordGalleryView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <TrackRecordGalleryView />
    </AppShell>
  );
}
