// app/(auth)/login/layout.tsx — the sign-in page's title (the page itself is a client component, which cannot export
// metadata). lib/page-titles.mjs; the root template adds the brand.
import type { Metadata } from 'next';
import { TITLES } from '@/lib/page-titles.mjs';

export const metadata: Metadata = { title: TITLES.login };

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
