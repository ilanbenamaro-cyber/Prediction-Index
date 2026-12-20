// app/layout.tsx — root layout. Loads the two-font system (plan 10.2): Inter for text and UI (400/500/600), IBM Plex
// Mono for numbers (tabular; 400/600 only, 500 dropped: FE P2-11) — exposed as the CSS variables app/globals.css consumes.
//
// BOTH fonts are SELF-HOSTED from @fontsource packages (SIL OFL 1.1), never next/font/google, so a build needs no
// network: for Inter, Google Fonts sometimes serves extension-less `/l/font?kit=…` URLs, which next/font's loader
// cannot parse ("Cannot read properties of null (reading '1')"), so the Vercel build failed on 2026-12-07 while the same
// build passed locally; and a local build failed on 2026-12-19 when Google Fonts was unreachable for Plex Mono.
// next/font/local preloads every listed file: two mono files (latin 400 + 600) instead of the three Google weights.
import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { NAME, DESCRIPTION, TITLE_TEMPLATE, THEME, siteUrl } from '@/lib/brand.mjs';
import './globals.css';

const inter = localFont({
  src: '../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  weight: '100 900',
  style: 'normal',
  variable: '--font-inter',
  display: 'swap',
});
const plexMono = localFont({
  src: [
    { path: '../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: '../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2', weight: '600', style: 'normal' },
  ],
  variable: '--font-plex-mono',
  display: 'swap',
  fallback: ['ui-monospace', 'SF Mono', 'monospace'],
});

// Brand strings come from lib/brand.mjs only (O6). Pages set their own part of the title (lib/page-titles.mjs); the
// template adds the brand. app/icon.svg and app/manifest.ts are picked up by Next's file conventions.
export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: { default: NAME, template: TITLE_TEMPLATE },
  description: DESCRIPTION,
  applicationName: NAME,
  // Share cards (plan 6.1): app/opengraph-image.tsx is added to og:image by Next's file convention; X falls back to it.
  openGraph: { type: 'website', siteName: NAME, title: NAME, description: DESCRIPTION },
  twitter: { card: 'summary_large_image', title: NAME, description: DESCRIPTION },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: THEME.theme, colorScheme: 'dark' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${plexMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
