// app/(gallery)/dev/gallery/calibration/page.tsx — UI gallery: one market's calibration (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, CalibrationView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <CalibrationView />
    </AppShell>
  );
}
