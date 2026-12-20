// app/(gallery)/dev/gallery/how-it-works/page.tsx — UI gallery: the method page (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, HowItWorksView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <HowItWorksView />
    </AppShell>
  );
}
