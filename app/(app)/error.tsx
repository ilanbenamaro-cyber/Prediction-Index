'use client';
// app/(app)/error.tsx — the app shell's error boundary: the last line for any page without its own error.tsx. Every
// data path already degrades on its own (ErrorState with a ref); this catches an unanticipated throw and shows the
// same ErrorState inside the shell instead of Next's default page. Never the error's text; the digest is the ref.
import { SegmentError, type BoundaryProps } from '@/components/ui/SegmentError';
import { APP_ERROR_TITLE } from '@/lib/page-titles.mjs';

export default function AppError(props: BoundaryProps) {
  return <SegmentError {...props} title={APP_ERROR_TITLE} />;
}
