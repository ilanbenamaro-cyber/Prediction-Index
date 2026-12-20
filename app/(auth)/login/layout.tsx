// app/(auth)/login/layout.tsx — the sign-in page's title (the page itself is a client component, which cannot export
// metadata). lib/page-titles.mjs; the root template adds the brand.
import type { Metadata } from 'next';
import { TITLES } from '@/lib/page-titles.mjs';

export const metadata: Metadata = { title: TITLES.login };
// Rendered per request (PR 5.9): the report-only CSP nonce (lib/csp.mjs) only reaches Next's scripts in a dynamic
// render; a prerendered page has no request to read it from.
export const dynamic = 'force-dynamic';

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
