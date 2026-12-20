// app/manifest.ts — the web app manifest (/manifest.webmanifest; PR P2-3, manifest only: no service worker, no push).
// Static (no request data), so Next renders it once at build. Names and colours come from lib/brand.mjs, whose THEME
// is held to the --bg token by test/meta-and-states.test.js. The icon is app/icon.svg (served at /icon.svg).
import type { MetadataRoute } from 'next';
import { NAME, SHORT_NAME, DESCRIPTION, THEME } from '@/lib/brand.mjs';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: NAME,
    short_name: SHORT_NAME,
    description: DESCRIPTION,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: THEME.background,
    theme_color: THEME.theme,
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
}
