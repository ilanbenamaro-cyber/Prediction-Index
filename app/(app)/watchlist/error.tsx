'use client';
// app/(app)/watchlist/error.tsx — the watchlist's error boundary (inside the shell): ErrorState with the digest as the reference,
// never the error's text (components/ui/SegmentError.tsx).
import { SegmentError, type BoundaryProps } from '@/components/ui/SegmentError';

export default function WatchlistError(props: BoundaryProps) {
  return <SegmentError {...props} title="Couldn’t load your watchlist" />;
}
