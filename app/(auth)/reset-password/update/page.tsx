// app/(auth)/reset-password/update/page.tsx — steps 2–3 of the password reset (SEC S-12): the emailed link lands here
// with ?code=; the form exchanges it for a recovery session, then sets the new password. Public (exact path). The
// server reads only whether a session already exists (e.g. the code was exchanged and the page reloaded).
import type { Metadata } from 'next';
import { TITLES } from '@/lib/page-titles.mjs';
import { getSessionUser } from '@/lib/auth/session';
import { UpdatePasswordForm } from './UpdatePasswordForm';

export const metadata: Metadata = { title: TITLES.resetPasswordUpdate };

export default async function UpdatePasswordPage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  const { code } = await searchParams;
  const user = await getSessionUser();
  return <UpdatePasswordForm code={typeof code === 'string' ? code : null} signedIn={user != null} />;
}
