// app/(app)/edge/[id]/page.tsx — edge detail. Server component: reads via the server-only
// service-role module, computes the canonical books string server-side (core/edges/detect.js
// canonicalJson, the recipe that produced booksSha256) and hands it to a client component that
// SHA-256s it in the browser. Unknown id (no current row, no events) → 404. The tab title is the edge's event title
// (lib/page-titles.mjs), from the same per-request read the page renders (lib/page-reads.ts).
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { readEdgeOnce } from '@/lib/page-reads';
import { edgeTitle, TITLES } from '@/lib/page-titles.mjs';
import { edgeHeading } from '@/lib/format-detail.mjs';
import { canonicalJson } from '@/core/edges/detect.js';
import { EdgeDetail, type EdgeData, type EdgeEvent } from '@/components/screener/EdgeDetail';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  try {
    const r = await readEdgeOnce(id);
    return { title: r ? edgeTitle(r.edge, id, edgeHeading(r.edge)) : TITLES.notFound };
  } catch {
    return { title: TITLES.edge }; // the page's own read fails the same way and shows the error boundary
  }
}

export default async function EdgePage({ params }: Props) {
  const { id } = await params;
  const r = await readEdgeOnce(id); // throws on DB error → (app)/error.tsx
  if (!r) notFound();
  const edge = r.edge as EdgeData;
  return (
    <EdgeDetail
      edge={edge}
      current={r.current}
      firstSeenAt={r.firstSeenAt}
      updatedAt={r.updatedAt}
      events={r.events as EdgeEvent[]}
      canonical={canonicalJson(edge.booksUsed)}
      nowMs={Date.now()}
      olderOmitted={r.olderOmitted}
      absentScans={r.absentScans}
      gaps={r.gaps}
    />
  );
}
