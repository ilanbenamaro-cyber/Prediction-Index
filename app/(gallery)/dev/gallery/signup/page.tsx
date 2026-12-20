// app/(gallery)/dev/gallery/signup/page.tsx — UI gallery: the invite-acceptance form (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { SignupView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return <SignupView />;
}
