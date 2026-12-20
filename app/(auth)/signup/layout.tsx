// app/(auth)/signup/layout.tsx — the signup URL can carry ?code= (a long-lived secret
// for org join codes). no-referrer guarantees that param never rides a Referer header
// off-origin (Opus F3), even before the client-side history.replaceState strip runs. It also sets the page title (the
// page is a client component, which cannot export metadata).
import type { Metadata } from 'next';
import { TITLES } from '@/lib/page-titles.mjs';

export const metadata: Metadata = { title: TITLES.signup, referrer: 'no-referrer' };
// Rendered per request (PR 5.9): the report-only CSP nonce (lib/csp.mjs) only reaches Next's scripts in a dynamic
// render; a prerendered page has no request to read it from.
export const dynamic = 'force-dynamic';

export default function SignupLayout({ children }: { children: React.ReactNode }) {
  return children;
}
