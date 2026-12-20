// app/(app)/[...missing]/page.tsx — every path no other route matches lands here and becomes a 404 rendered by
// app/(app)/not-found.tsx, inside the app shell. A catch-all is the lowest-priority match, so every real route,
// API handler and metadata file still wins.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { TITLES } from '@/lib/page-titles.mjs';

export const metadata: Metadata = { title: TITLES.notFound };

export default function MissingPage() {
  notFound();
}
