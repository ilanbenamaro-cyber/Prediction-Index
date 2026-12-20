// app/(gallery)/dev/gallery/terms/page.tsx — UI gallery: the terms and disclaimers (draft pending legal review)
// (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { TermsGalleryView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return <TermsGalleryView />;
}
