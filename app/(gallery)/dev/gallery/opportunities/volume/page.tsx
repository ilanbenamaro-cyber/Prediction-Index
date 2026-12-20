// app/(gallery)/dev/gallery/opportunities/volume/page.tsx — UI gallery: the home at prod volume, 20 edges and 130 signals (fixtures only; 404 unless UI_GALLERY=on).
// Its search params (filters, sort, "Show all", ?open=) drive the view, as on the real page.
import { requireGallery } from '../../_lib/guard';
import { AppShell, OpportunitiesView } from '../../_lib/views';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  requireGallery();
  const raw = await searchParams;
  const sp: Record<string, string | undefined> = {};
  for (const [k, val] of Object.entries(raw)) sp[k] = Array.isArray(val) ? val[0] : val;
  return (
    <AppShell>
      <OpportunitiesView variant="volume" sp={sp} />
    </AppShell>
  );
}
