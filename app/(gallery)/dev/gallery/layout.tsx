// app/(gallery)/dev/gallery/layout.tsx — the UI gallery (PR 5.0, plan 10.7): every page view and component rendered
// from test/fixtures with no DB and no auth. Exists only when UI_GALLERY=on (.env.local); otherwise a 404 here, and
// the middleware keeps the session gate (lib/ui-gallery.mjs). Never indexed.
import type { Metadata } from 'next';
import { requireGallery } from './_lib/guard';
import { TITLES } from '@/lib/page-titles.mjs';
import { GalleryBar } from './_lib/views';
import './gallery.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: TITLES.gallery, robots: { index: false, follow: false } };

export default function GalleryLayout({ children }: { children: React.ReactNode }) {
  requireGallery();
  return (
    <>
      {children}
      <GalleryBar />
    </>
  );
}
