// app/(gallery)/dev/gallery/page.tsx — UI gallery: the index (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from './_lib/guard';
import { IndexView } from './_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return <IndexView />;
}
