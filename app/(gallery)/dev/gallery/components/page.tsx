// app/(gallery)/dev/gallery/components/page.tsx — UI gallery: components on their own (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell, ComponentsView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <ComponentsView />
    </AppShell>
  );
}
