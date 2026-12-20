// app/(auth)/reset-password/layout.tsx — the password reset pages (SEC S-12). Rendered per request (PR 5.9): the
// report-only CSP nonce only reaches Next's scripts in a dynamic render. no-referrer: the update page's URL carries the
// one-time ?code= until the page strips it, so it must never ride a Referer header off-origin (as /signup does).
import type { Metadata } from 'next';

export const metadata: Metadata = { referrer: 'no-referrer' };
export const dynamic = 'force-dynamic';

export default function ResetPasswordLayout({ children }: { children: React.ReactNode }) {
  return children;
}
