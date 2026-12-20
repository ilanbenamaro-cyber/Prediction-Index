// app/(gallery)/dev/gallery/reset-password/update/page.tsx — UI gallery: the new-password form as a recovery session
// sees it (fixtures only; 404 unless UI_GALLERY=on; never submitted from here).
import { requireGallery } from '../../_lib/guard';
import { ResetUpdateView } from '../../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return <ResetUpdateView />;
}
