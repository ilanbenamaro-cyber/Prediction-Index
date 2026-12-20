'use client';
// app/(auth)/reset-password/ResetRequestForm.tsx — the reset request form (SEC S-12). Posts to the requestPasswordReset
// Server Action (no Supabase client in the browser). After an accepted request the same message shows for every
// address; a rate limit or an outage shows as an alert, with copy that says to wait rather than retry at once.
import { useActionState } from 'react';
import Link from 'next/link';
import { requestPasswordReset, type ResetFormState } from './actions';
import { NAME } from '@/lib/brand.mjs';

const IDLE: ResetFormState = { status: 'idle' };

export function ResetRequestForm() {
  const [state, action, pending] = useActionState(requestPasswordReset, IDLE);
  const sent = state.status === 'done' && state.outcome === 'sent';
  const problem = state.status === 'invalid' || (state.status === 'done' && state.outcome !== 'sent') ? state.message : null;
  return (
    <main className="login-wrap">
      <form className="login-card" action={action} data-field="reset-request">
        <h1 className="login-brand">
          <span className="topbar-mark" aria-hidden="true" />
          {NAME}
        </h1>
        <p className="login-sub">
          Reset your password.
          <span>We’ll email a link to the address you sign in with.</span>
        </p>

        {sent ? (
          <p className="login-ok" role="status" data-field="reset-sent">
            {state.message}
          </p>
        ) : (
          <>
            <label className="login-field">
              <span className="label">Email</span>
              <input type="email" name="email" autoComplete="email" required maxLength={254} />
            </label>
            {problem && (
              <div className="login-err" role="alert" data-field="reset-error">
                {problem}
              </div>
            )}
            <button className="login-btn" type="submit" disabled={pending}>
              {pending ? 'Sending…' : 'Email me a reset link'}
            </button>
          </>
        )}
        <div className="login-foot faint">
          <Link href="/login" data-field="back-to-login">
            Back to sign in
          </Link>
        </div>
      </form>
    </main>
  );
}
