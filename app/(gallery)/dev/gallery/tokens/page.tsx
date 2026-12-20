// app/(gallery)/dev/gallery/tokens/page.tsx — UI gallery: design tokens (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../_lib/guard';
import { TokensView } from '../_lib/views';

export const dynamic = 'force-dynamic';

export default function Page() {
  requireGallery();
  return <TokensView />;
}
