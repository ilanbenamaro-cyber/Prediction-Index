// app/(gallery)/dev/gallery/how-it-works/page.tsx — UI gallery: the method page in the public shell, as /how-it-works
// renders it since PR 6.1 (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { HowItWorksView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return <HowItWorksView />;
}
