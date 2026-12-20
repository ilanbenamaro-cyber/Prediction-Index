// app/(gallery)/dev/gallery/charts/page.tsx — UI gallery: the chart kit on fixtures (PR 5.2; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, ChartsView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <ChartsView />
    </AppShell>
  );
}
