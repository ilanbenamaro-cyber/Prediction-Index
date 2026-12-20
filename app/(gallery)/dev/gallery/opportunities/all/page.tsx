// app/(gallery)/dev/gallery/opportunities/all/page.tsx — UI gallery: the home with everything shown (dust, small, untradable) (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../../_lib/guard';
import { AppShell, OpportunitiesView } from '../../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <OpportunitiesView variant="all" />
    </AppShell>
  );
}
