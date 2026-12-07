// app/layout.tsx — root layout. Loads the two-font system of the D31 look: Inter for text and UI,
// IBM Plex Mono for numbers (tabular) — exposed as the CSS variables app/globals.css consumes.
//
// Inter is SELF-HOSTED from the @fontsource-variable/inter package, not next/font/google: for Inter, Google Fonts
// sometimes serves extension-less `/l/font?kit=…` URLs, which next/font's loader cannot parse ("Cannot read
// properties of null (reading '1')"), so the Vercel build failed on 2026-12-07 while the same build passed locally.
import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { IBM_Plex_Mono } from 'next/font/google';
import './globals.css';

const inter = localFont({
  src: '../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  weight: '100 900',
  style: 'normal',
  variable: '--font-inter',
  display: 'swap',
});
const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-plex-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Prediction Index',
  description: 'Polymarket edges you can verify: guaranteed contradictions and statistical calibration signals.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${plexMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
