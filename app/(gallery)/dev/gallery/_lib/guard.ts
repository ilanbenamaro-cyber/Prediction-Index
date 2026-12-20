// app/(gallery)/dev/gallery/_lib/guard.ts — the gallery's own gate (PR 5.0). The layout and every gallery page call
// requireGallery() first: without UI_GALLERY=on (set only in .env.local, never on Vercel) the route is a 404. The
// middleware half (lib/ui-gallery.mjs galleryBypassesGate) only decides whether the session gate runs.
import { notFound } from 'next/navigation';
import { galleryEnabled } from '@/lib/ui-gallery.mjs';

export function requireGallery(env: Record<string, string | undefined> = process.env): void {
  if (!galleryEnabled(env)) notFound();
}
