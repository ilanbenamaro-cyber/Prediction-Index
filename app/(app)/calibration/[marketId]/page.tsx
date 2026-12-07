// app/(app)/calibration/[marketId]/page.tsx — one market's calibration panel (phase 2). Works for any open Yes/No
// market, on the list or not; 404 only when gamma does not know the market. Server component.
import { notFound } from 'next/navigation';
import { readCalibrationMarket } from '@/lib/calibration-read.mjs';
import { CalibrationPanel, type CalMarketData } from '@/components/screener/CalibrationPanel';

export const dynamic = 'force-dynamic';

export default async function CalibrationMarketPage({ params }: { params: Promise<{ marketId: string }> }) {
  const { marketId } = await params;
  if (!/^\d{1,12}$/.test(marketId)) notFound();
  const d = await readCalibrationMarket(marketId); // throws on DB error → (app)/error.tsx
  if (!d) notFound();
  return <CalibrationPanel d={d as CalMarketData} />;
}
