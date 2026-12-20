// app/(auth)/reset-password/page.tsx — step 1 of the password reset (SEC S-12): ask for the sign-in email, send the
// link. Public (exact path, lib/public-paths.mjs). The answer never says whether an account uses the address.
import type { Metadata } from 'next';
import { TITLES } from '@/lib/page-titles.mjs';
import { ResetRequestForm } from './ResetRequestForm';

export const metadata: Metadata = { title: TITLES.resetPassword };

export default function ResetPasswordPage() {
  return <ResetRequestForm />;
}
