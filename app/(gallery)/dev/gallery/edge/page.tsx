// app/(gallery)/dev/gallery/edge/page.tsx — UI gallery: one guaranteed edge (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, EdgeView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <EdgeView />
    </AppShell>
  );
}
