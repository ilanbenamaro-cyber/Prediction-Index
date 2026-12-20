// app/(gallery)/dev/gallery/not-found/page.tsx — UI gallery: the in-shell 404 (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, NotFoundView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <NotFoundView />
    </AppShell>
  );
}
