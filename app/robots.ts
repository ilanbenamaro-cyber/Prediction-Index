// app/robots.ts — /robots.txt (plan 6.1, ruling R1): crawlers may read the public pages and the share image, nothing
// else; the sitemap lists the same pages. Static (built once); the rules live in lib/public-paths.mjs.
import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/brand.mjs';
import { flags } from '@/lib/flags.mjs';
import { robotsRules } from '@/lib/public-paths.mjs';

export default function robots(): MetadataRoute.Robots {
  return robotsRules(siteUrl(), flags);
}
