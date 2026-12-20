// app/(gallery)/dev/gallery/welcome/page.tsx — UI gallery: the public landing page from the committed snapshot, with the
// record headline as the flag-on page shows it (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { WelcomeGalleryView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return <WelcomeGalleryView />;
}
