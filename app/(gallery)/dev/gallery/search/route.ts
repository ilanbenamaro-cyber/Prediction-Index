// app/(gallery)/dev/gallery/search/route.ts — the gallery's search answer (PR 5.9): the top bar's search on gallery
// pages calls this instead of /api/search, so the combobox can be walked with the keyboard on fixture markets (no
// network, no sign-in). Same JSON shape as /api/search. 404 unless UI_GALLERY=on, like every gallery page.
import { galleryEnabled } from '@/lib/ui-gallery.mjs';
import { MARKET_SHAPES, marketRecord } from '@/test/fixtures/gallery/index.mjs';
import type { SearchResult } from '@/app/api/search/route';

export const dynamic = 'force-dynamic';

const TYPE_OF: Record<string, SearchResult['type']> = {
  binary: 'binary',
  survival: 'survival',
  bucket: 'bucket_pmf',
  'bucket-guarded': 'bucket_pmf',
  touch: 'directional_touch',
  categorical: 'categorical',
  'deadline-cdf': 'deadline_cdf',
};

export function GET(request: Request): Response {
  if (!galleryEnabled()) return new Response('Not found', { status: 404 });
  const q = (new URL(request.url).searchParams.get('q') ?? '').trim().toLowerCase();
  const all: SearchResult[] = MARKET_SHAPES.map((shape: string, i: number) => {
    const rec = marketRecord(shape) as { asset?: { id?: string; title?: string; question?: string } } | null;
    return {
      slug: rec?.asset?.id ?? shape,
      title: rec?.asset?.title || rec?.asset?.question || `Fixture market (${shape})`,
      closed: false,
      active: true,
      volume: 1_000_000 - i * 90_000,
      type: TYPE_OF[shape] ?? null,
      category: 'Fixture',
    };
  });
  // "zz…" shows the empty state; "fail" shows the error line with a reference
  if (q.startsWith('fail')) return Response.json({ error: 'internal', ref: 'gallery-ref' }, { status: 500 });
  const results = q.startsWith('zz') ? [] : all;
  return Response.json({ results });
}
