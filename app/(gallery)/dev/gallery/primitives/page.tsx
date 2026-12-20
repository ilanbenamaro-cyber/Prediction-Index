// app/(gallery)/dev/gallery/primitives/page.tsx — UI gallery: the PR 5.1 shell and primitives (components/ui) in every
// state (fixed values; 404 unless UI_GALLERY=on). `?sort=` drives the data table demo, as on a real page.
import { requireGallery } from '../_lib/guard';
import { AppShell } from '../_lib/views';
import { PrimitivesView } from '../_lib/primitives';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  requireGallery();
  const sort = (await searchParams).sort;
  return (
    <AppShell>
      <PrimitivesView sort={typeof sort === 'string' ? sort : undefined} />
    </AppShell>
  );
}
