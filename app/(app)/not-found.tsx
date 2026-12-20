// app/(app)/not-found.tsx — the 404 inside the app shell (VX P1-16): any notFound() under (app) (an unknown edge or
// calibration id) and every unknown path (app/(app)/[...missing]/page.tsx sends those here, so they get the shell
// instead of Next's bare default). Signed out, middleware sends the path to /login first, as for any gated page.
import type { Metadata } from 'next';
import { NotFoundState } from '@/components/ui/NotFoundState';
import { TITLES } from '@/lib/page-titles.mjs';

export const metadata: Metadata = { title: TITLES.notFound };

export default function AppNotFound() {
  return (
    <div className="page-inner">
      <NotFoundState />
    </div>
  );
}
