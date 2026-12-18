// app/(app)/edge/[id]/page.tsx — edge detail. Server component: reads via the server-only
// service-role module, computes the canonical books string server-side (core/edges/detect.js
// canonicalJson, the recipe that produced booksSha256) and hands it to a client component that
// SHA-256s it in the browser. Unknown id (no current row, no events) → 404.
import { notFound } from 'next/navigation';
import { readEdge } from '@/lib/edge-read.mjs';
import { canonicalJson } from '@/core/edges/detect.js';
import { EdgeDetail, type EdgeData, type EdgeEvent } from '@/components/screener/EdgeDetail';

export const dynamic = 'force-dynamic';

export default async function EdgePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await readEdge(id); // throws on DB error → (app)/error.tsx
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
