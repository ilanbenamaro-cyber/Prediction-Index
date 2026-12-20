// app/(app)/page.tsx — Opportunities, the home page (D31; layout PR 5.3). Guaranteed contradiction edges and statistical
// calibration signals in separate sections, then the full table; filters, sort and the Details drawer live in the URL.
// Old market deep links (/?m=<slug>) redirect to the market page.
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { TITLES } from '@/lib/page-titles.mjs';
import { readOpportunities, readDrawer, readCardSpells } from '@/lib/opportunities-read.mjs';
import { parseOppParams, oppHref } from '@/lib/opportunities-format.mjs';
import { loadOpportunities, OPPS_ERROR_TITLE } from '@/lib/opportunities-view.mjs';
import { safeError } from '@/lib/safe-error.mjs';
import { ErrorState } from '@/components/ui/ErrorState';
import { canonicalJson } from '@/core/edges/detect.js';
import { HomeView } from '@/components/opportunities/HomeView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: TITLES.home };

type SP = Record<string, string | string[] | undefined>;

export default async function OpportunitiesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;
  const sp: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) sp[k] = Array.isArray(v) ? v[0] : v;
  // old deep links: watchlist rows used numeric market ids, search used event slugs
  if (sp.m) redirect(/^\d+$/.test(sp.m) ? `/watchlist?m=${sp.m}` : `/markets?m=${encodeURIComponent(sp.m)}`);
  const f = parseOppParams(sp);
  const nowMs = Date.now();

  const res = await loadOpportunities(readOpportunities, { filters: f, nowMs, context: 'opportunities home' });
  // `=== false` (not `!res.ok`): narrows the LoadResult union under tsconfig.check.json too (no strictNullChecks)
  if (res.ok === false) {
    return (
      <div className="page-inner">
        <h1 className="page-title">Opportunities</h1>
        <ErrorState title={OPPS_ERROR_TITLE} errorRef={res.ref} retryHref={oppHref(sp, {})} />
      </div>
    );
  }
  const { data, view: v } = res;
  // a failing drawer read shows an error panel with a ref; it never takes the whole page down
  let drawer: Awaited<ReturnType<typeof readDrawer>> = null;
  let drawerMissing = false;
  let drawerErrorRef: string | null = null;
  if (f.open) {
    try {
      drawer = await readDrawer(f.open);
      if (!drawer) drawerMissing = true;
    } catch (e) {
      drawerErrorRef = safeError(e, `opportunities drawer ${f.open}`).ref;
    }
  }
  // card sparklines: a failed read logs with a ref and the cards render without them (never takes the page down)
  let spark = {};
  try {
    spark = await readCardSpells(v.guaranteedCards.map((it: { id: string }) => it.id));
  } catch (e) {
    safeError(e, 'opportunities card sparklines');
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rec: any = drawer ? ((drawer as any).edge ?? (drawer as any).signal) : null;
  const canonical = rec?.booksUsed ? canonicalJson(rec.booksUsed) : null;
  return (
    <HomeView
      data={data}
      v={v}
      f={f}
      sp={sp}
      drawer={drawer}
      drawerMissing={drawerMissing}
      drawerErrorRef={drawerErrorRef}
      canonical={canonical}
      spark={spark}
      nowMs={nowMs}
    />
  );
}
