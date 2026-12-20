// app/(gallery)/dev/gallery/error/page.tsx — UI gallery: the route error boundary (404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, ErrorBoundaryView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <ErrorBoundaryView />
    </AppShell>
  );
}
