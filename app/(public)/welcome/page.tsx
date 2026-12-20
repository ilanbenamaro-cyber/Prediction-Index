// app/(public)/welcome/page.tsx — the public landing page (plan 10.6 "/welcome", plan 6.1, ruling R1). Static: it renders
// the committed snapshot lib/welcome-snapshot.json (scripts/dry/welcome-snapshot.mjs) and never reads Supabase. The one
// exception is the record's headline, rendered only while flags.publicTrackRecord is on (O5) and read through the
// cached reader under this page's revalidation window (ISR), so never per request. Signed-out visitors to `/` land
// here (middleware).
import type { Metadata } from 'next';
import SNAPSHOT from '@/lib/welcome-snapshot.json';
import { welcomeModel } from '@/lib/welcome-format.mjs';
import { flags } from '@/lib/flags.mjs';
import { TITLES } from '@/lib/page-titles.mjs';
import { DESCRIPTION } from '@/lib/brand.mjs';
import { WelcomeView } from '@/components/public/Welcome';
import { RecordHeadline } from '@/components/public/RecordHeadline';

export const revalidate = 300; // only matters with the record headline on (the cached read revalidates every 5 min)
export const metadata: Metadata = { title: TITLES.welcome, description: DESCRIPTION, alternates: { canonical: '/welcome' } };

export default function WelcomePage() {
  return <WelcomeView m={welcomeModel(SNAPSHOT)} record={flags.publicTrackRecord ? <RecordHeadline /> : undefined} />;
}
