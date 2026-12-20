// app/(gallery)/dev/gallery/track-record/public/page.tsx — UI gallery: the signed-out track record (flags.publicTrackRecord
// on): settled rows and aggregates only, in the public shell (fixtures only; 404 unless UI_GALLERY=on).
import { requireGallery } from '../../_lib/guard';
import { PublicTrackRecordGalleryView } from '../../_lib/views';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  requireGallery();
  const sp = await searchParams;
  return <PublicTrackRecordGalleryView kind={one(sp.kind)} status={one(sp.status)} p={one(sp.p)} />;
}
