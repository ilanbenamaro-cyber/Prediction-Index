// app/(public)/terms/page.tsx — plain-language terms and disclaimers (plan 6.1, product audit P0-2). Public and static.
// A draft pending legal review (owner item O5): the page says so in a visible note (components/public/Terms.tsx).
import type { Metadata } from 'next';
import { TITLES } from '@/lib/page-titles.mjs';
import { TermsView } from '@/components/public/Terms';

export const metadata: Metadata = { title: TITLES.terms, alternates: { canonical: '/terms' } };

export default function TermsPage() {
  return <TermsView />;
}
