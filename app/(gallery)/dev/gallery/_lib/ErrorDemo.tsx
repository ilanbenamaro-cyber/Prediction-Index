'use client';
// app/(gallery)/dev/gallery/_lib/ErrorDemo.tsx — the gallery's error page renders the body of app/(app)/error.tsx
// (SegmentError, with the same title). Next hands a boundary an Error and a reset function, which a server page cannot
// pass to a client component, so this client island makes them: one server error (a digest, the ref the user sees) and
// one client-side throw (no digest, so no ref line). The message is a canary: the boundary must never print it. The
// boundary's console log is off here (these errors are staged), so the page keeps zero console errors;
// test/meta-and-states.test.js renders every real error.tsx.
import { SegmentError } from '@/components/ui/SegmentError';
import { APP_ERROR_TITLE } from '@/lib/page-titles.mjs';

export const CANARY = 'canary: raw upstream text must never reach the page';

function fakeError(digest?: string): Error & { digest?: string } {
  const e: Error & { digest?: string } = new Error(CANARY);
  if (digest) e.digest = digest;
  return e;
}

export function ErrorDemo({ digest }: { digest?: string }) {
  return <SegmentError error={fakeError(digest)} reset={() => {}} title={APP_ERROR_TITLE} log={false} />;
}
