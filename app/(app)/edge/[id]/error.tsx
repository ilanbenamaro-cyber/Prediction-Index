'use client';
// app/(app)/edge/[id]/error.tsx — the edge page's error boundary (inside the shell): ErrorState with the digest as the reference,
// never the error's text (components/ui/SegmentError.tsx).
import { SegmentError, type BoundaryProps } from '@/components/ui/SegmentError';

export default function EdgeError(props: BoundaryProps) {
  return <SegmentError {...props} title="Couldn’t load this opportunity" />;
}
