// app/(gallery)/dev/gallery/track-record/page.tsx — UI gallery: the track record (fixtures only; 404 unless UI_GALLERY=on).
// ?kind= / ?status= / ?p= drive the row filters exactly as on /track-record.
import { requireGallery } from '../_lib/guard';
import { AppShell, TrackRecordGalleryView } from '../_lib/views';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  requireGallery();
  const sp = await searchParams;
  return (
    <AppShell>
      <TrackRecordGalleryView kind={one(sp.kind)} status={one(sp.status)} p={one(sp.p)} />
    </AppShell>
  );
}
