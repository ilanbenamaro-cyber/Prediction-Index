'use server';
// app/(auth)/reset-password/actions.ts — the password reset flow's Server Actions (SEC S-12; rules and copy in
// lib/password-reset.mjs). All three run with the cookie-bound server client and the anon key, never the service role.
//   requestPasswordReset  → auth.resetPasswordForEmail(email, { redirectTo: siteUrl() + /reset-password/update }). The
//                           origin is our own constant (lib/brand.mjs), never the request's Host. The answer is the same
//                           whether or not an account uses the address. A per-instance courtesy brake (lib/rate-limit.mjs:
//                           per client address and per email) sits in front of Supabase's own limits (O7).
//   exchangeRecoveryCode  → auth.exchangeCodeForSession(code): needs the PKCE verifier cookie step 1 set in this browser.
//   updatePassword        → a live getUser() check, then auth.updateUser({ password }), then signOut({ scope: 'others' }).
import { createHash } from 'node:crypto';
import { headers } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { siteUrl } from '@/lib/brand.mjs';
import { createRateLimiter } from '@/lib/rate-limit.mjs';
import { safeError } from '@/lib/safe-error.mjs';
import {
  NO_RESET_SESSION,
  PASSWORD_UPDATED,
  RESET_BAD_EMAIL,
  mapUpdateError,
  normalizeEmail,
  passwordProblem,
  requestCopy,
  requestOutcome,
  resetRedirectTo,
  validCode,
  type ResetOutcome,
} from '@/lib/password-reset.mjs';

export type ResetFormState = { status: 'idle' } | { status: 'done'; outcome: ResetOutcome; message: string } | { status: 'invalid'; message: string };
export type UpdateFormState = { status: 'idle' } | { status: 'error'; message: string } | { status: 'done'; message: string };

const byClient = createRateLimiter({ limit: 5, windowMs: 15 * 60_000 });
const byEmail = createRateLimiter({ limit: 3, windowMs: 60 * 60_000 });

async function clientKey(): Promise<string> {
  const h = await headers();
  const ip = (h.get('x-forwarded-for') ?? '').split(',')[0].trim() || h.get('x-real-ip') || 'unknown';
  return `ip:${ip}`;
}

/** Step 1: send the reset email. Same answer for every accepted address. */
export async function requestPasswordReset(_prev: ResetFormState, form: FormData): Promise<ResetFormState> {
  const email = normalizeEmail(form.get('email'));
  if (!email) return { status: 'invalid', message: RESET_BAD_EMAIL };
  const emailKey = `em:${createHash('sha256').update(email.toLowerCase()).digest('hex')}`;
  if (!byClient.take(await clientKey()).ok || !byEmail.take(emailKey).ok) {
    return { status: 'done', outcome: 'rate_limited', message: requestCopy('rate_limited') };
  }
  let outcome: ResetOutcome;
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: resetRedirectTo(siteUrl()) });
    outcome = requestOutcome(error);
    if (error) safeError(error, `requestPasswordReset (${outcome})`); // logged without the address
  } catch (e) {
    safeError(e, 'requestPasswordReset');
    outcome = 'unavailable';
  }
  return { status: 'done', outcome, message: requestCopy(outcome) };
}

/** Step 2: trade the emailed code for a recovery session (this browser's PKCE verifier cookie is required). */
export async function exchangeRecoveryCode(code: string): Promise<{ ok: boolean }> {
  if (!validCode(code)) return { ok: false };
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      safeError(error, 'exchangeRecoveryCode');
      return { ok: false };
    }
    return { ok: true };
  } catch (e) {
    safeError(e, 'exchangeRecoveryCode');
    return { ok: false };
  }
}

/** Step 3: set the new password for the signed-in (recovery) session, then sign the account's other sessions out. */
export async function updatePassword(_prev: UpdateFormState, form: FormData): Promise<UpdateFormState> {
  const password = form.get('password');
  const problem = passwordProblem(password, form.get('confirm'));
  if (problem) return { status: 'error', message: problem };
  try {
    const supabase = await createClient();
    const { data, error: userError } = await supabase.auth.getUser();
    if (userError || !data?.user) return { status: 'error', message: NO_RESET_SESSION };
    const { error } = await supabase.auth.updateUser({ password: String(password) });
    if (error) {
      safeError(error, 'updatePassword');
      return { status: 'error', message: mapUpdateError(error) };
    }
    const { error: othersError } = await supabase.auth.signOut({ scope: 'others' });
    if (othersError) safeError(othersError, 'updatePassword signOut others'); // the new password is set either way
    return { status: 'done', message: PASSWORD_UPDATED };
  } catch (e) {
    safeError(e, 'updatePassword');
    return { status: 'error', message: mapUpdateError(null) };
  }
}
