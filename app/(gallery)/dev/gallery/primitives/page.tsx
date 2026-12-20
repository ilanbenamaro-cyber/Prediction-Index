// app/(gallery)/dev/gallery/primitives/page.tsx — UI gallery: the PR 5.1 shell and primitives (components/ui) in every
// state (fixed values; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { AppShell } from '../_lib/views';
import { PrimitivesView } from '../_lib/primitives';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return (
    <AppShell>
      <PrimitivesView />
    </AppShell>
  );
}
