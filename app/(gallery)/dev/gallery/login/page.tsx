// app/(gallery)/dev/gallery/login/page.tsx — UI gallery: the sign-in form (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { LoginView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return <LoginView />;
}
