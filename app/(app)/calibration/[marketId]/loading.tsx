// app/(app)/calibration/[marketId]/loading.tsx — the calibration page's loading state (FE P1-2), streamed at once while the server reads.
// Title, words and layout: lib/loading-views.mjs (components/ui/PageSkeleton.tsx).
import { PageSkeleton } from '@/components/ui/PageSkeleton';
import { LOADING_VIEWS } from '@/lib/loading-views.mjs';

export default function CalibrationLoading() {
  const v = LOADING_VIEWS.calibration;
  return <PageSkeleton title={v.title} label={v.label} layout={v.layout} />;
}
