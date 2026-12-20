// app/(gallery)/dev/gallery/reset-password/page.tsx — UI gallery: the password reset request form (fixtures only; 404
// unless UI_GALLERY=on; never submitted from here).
import { requireGallery } from '../_lib/guard';
import { ResetRequestView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return <ResetRequestView />;
}
