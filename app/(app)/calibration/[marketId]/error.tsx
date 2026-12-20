'use client';
// app/(app)/calibration/[marketId]/error.tsx — the calibration page's error boundary (inside the shell): ErrorState with the digest as the reference,
// never the error's text (components/ui/SegmentError.tsx).
import { SegmentError, type BoundaryProps } from '@/components/ui/SegmentError';

export default function CalibrationError(props: BoundaryProps) {
  return <SegmentError {...props} title="Couldn’t load this calibration page" />;
}
