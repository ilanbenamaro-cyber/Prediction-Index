// app/(gallery)/dev/gallery/opportunities/page.tsx — UI gallery: the Opportunities home (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, OpportunitiesView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <OpportunitiesView />
    </AppShell>
  );
}
