// app/sitemap.ts — /sitemap.xml (plan 6.1, ruling R1): the public pages only (the record joins while
// flags.publicTrackRecord is on). Static; no lastModified, because no stored date says when a page last changed.
import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/brand.mjs';
import { flags } from '@/lib/flags.mjs';
import { indexablePaths } from '@/lib/public-paths.mjs';

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = siteUrl();
  return indexablePaths(flags).map((p) => ({ url: `${origin}${p}` }));
}
