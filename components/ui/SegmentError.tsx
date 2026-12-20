'use client';
// components/ui/SegmentError.tsx — the body of every app/(app)/**/error.tsx boundary (FE P1-2, VX P1-16). Next requires
// error boundaries to be client components; this renders the shared ErrorState inside the app shell (the layout
// above the boundary keeps the top bar and the bottom bar). It never prints the error's text: in production a server
// error reaches the client as a generic message plus a digest, and the digest is the reference the user can quote
// (it matches the server log). "Try again" refreshes the server data and re-renders the segment.
import { startTransition, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ErrorState } from './ErrorState';

export type BoundaryProps = { error: Error & { digest?: string }; reset: () => void };

export function SegmentError({ error, reset, title, hint, log = true }: BoundaryProps & { title: string; hint?: string; log?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    // browser console only (the operator trail is the server log under the same digest); the gallery's staged errors
    // pass log={false} so its pages stay at zero console errors
    if (log) console.error('[route-error]', error.digest ?? 'client-side error', error);
  }, [error, log]);

  return (
    <div className="page-inner" data-field="segment-error">
      <ErrorState
        title={title}
        errorRef={error.digest ?? null}
        hint={hint ?? 'Something went wrong while loading this page. It is usually temporary.'}
        onRetry={() =>
          startTransition(() => {
            router.refresh();
            reset();
          })
        }
      />
    </div>
  );
}
