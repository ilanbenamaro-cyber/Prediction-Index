// app/not-found.tsx — the 404 outside the app shell: only paths that never reach app/(app) (a notFound() in the auth
// pages, or the gallery with its flag off). No session here, so no search; the same words and the way back.
import type { Metadata } from 'next';
import { NotFoundState } from '@/components/ui/NotFoundState';
import { SiteFooter } from '@/components/public/SiteFooter';
import { TITLES } from '@/lib/page-titles.mjs';

export const metadata: Metadata = { title: TITLES.notFound };

export default function RootNotFound() {
  return (
    <>
      <main className="page-inner" id="main">
        <NotFoundState search={false} field="not-found-root" />
      </main>
      <SiteFooter />
    </>
  );
}
