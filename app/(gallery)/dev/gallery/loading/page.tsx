// app/(gallery)/dev/gallery/loading/page.tsx — UI gallery: every route's loading skeleton (404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, LoadingView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <LoadingView />
    </AppShell>
  );
}
