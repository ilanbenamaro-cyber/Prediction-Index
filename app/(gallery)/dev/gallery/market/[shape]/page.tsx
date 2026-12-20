// app/(gallery)/dev/gallery/market/[shape]/page.tsx — UI gallery: one market page per detail-view shape (fixtures only;
// 404 unless UI_GALLERY=on, and 404 for an unknown shape).
import { notFound } from 'next/navigation';
import { requireGallery } from '../../_lib/guard';
import { AppShell, MarketView } from '../../_lib/views';
import { SHAPES, type Shape } from '../../_lib/registry';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ shape: string }> }) {
  requireGallery();
  const { shape } = await params;
  if (!(SHAPES as readonly string[]).includes(shape)) notFound();
  return (
    <AppShell>
      <MarketView shape={shape as Shape} />
    </AppShell>
  );
}
