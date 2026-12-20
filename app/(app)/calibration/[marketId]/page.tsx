// app/(app)/calibration/[marketId]/page.tsx — one market's calibration panel (phase 2). Works for any open Yes/No
// market, on the list or not; 404 only when gamma does not know the market. Server component. The tab title is the
// market's question (lib/page-titles.mjs), from the same per-request read the page renders (lib/page-reads.ts). Layout
// PR 5.6: the canonical books string of the signal on the list is computed here (core/edges/detect.js canonicalJson,
// the recipe behind its booksSha256) and re-hashed in the browser.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { readCalibrationMarketOnce } from '@/lib/page-reads';
import { calibrationTitle, TITLES } from '@/lib/page-titles.mjs';
import { canonicalJson } from '@/core/edges/detect.js';
import { CalibrationPanel, type CalMarketData } from '@/components/screener/CalibrationPanel';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ marketId: string }> };
const ID_RE = /^\d{1,12}$/;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { marketId } = await params;
  if (!ID_RE.test(marketId)) return { title: TITLES.notFound };
  try {
    const d = await readCalibrationMarketOnce(marketId);
    return { title: d ? calibrationTitle(d, marketId) : TITLES.notFound };
  } catch {
    return { title: TITLES.calibration }; // the page's own read fails the same way and shows the error boundary
  }
}

export default async function CalibrationMarketPage({ params }: Props) {
  const { marketId } = await params;
  if (!ID_RE.test(marketId)) notFound();
  const d = await readCalibrationMarketOnce(marketId); // throws on DB error → (app)/error.tsx
  if (!d) notFound();
  const sig = (d.current ?? [])[0];
  const canonical = sig?.booksUsed ? canonicalJson(sig.booksUsed) : null;
  return <CalibrationPanel d={d as CalMarketData} nowMs={Date.now()} canonical={canonical} />;
}
