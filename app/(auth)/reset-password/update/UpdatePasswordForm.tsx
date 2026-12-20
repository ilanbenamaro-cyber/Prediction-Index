'use client';
// app/(auth)/reset-password/update/UpdatePasswordForm.tsx — choose a new password (SEC S-12).
// With ?code=: exchange it once on arrival (exchangeRecoveryCode; it needs the PKCE cookie from the request step, so a
// link opened in another browser fails with a plain "request a new one"), then strip the code from the address bar.
// Without a code: the form shows only if a session already exists. Submitting posts to updatePassword. No Supabase
// client in the browser.
import { useActionState, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { exchangeRecoveryCode, updatePassword, type UpdateFormState } from '../actions';
import { LINK_EXPIRED, MIN_PASSWORD, NO_RESET_SESSION, RESET_REQUEST_PATH, RESET_UPDATE_PATH } from '@/lib/password-reset.mjs';
import { NAME } from '@/lib/brand.mjs';

const IDLE: UpdateFormState = { status: 'idle' };
type Phase = 'checking' | 'ready' | 'expired' | 'no-session';

export function UpdatePasswordForm({ code, signedIn }: { code: string | null; signedIn: boolean }) {
  const [phase, setPhase] = useState<Phase>(code ? 'checking' : signedIn ? 'ready' : 'no-session');
  const [state, action, pending] = useActionState(updatePassword, IDLE);
  const exchanged = useRef(false);

  useEffect(() => {
    if (!code || exchanged.current) return; // once: the code is single-use (and React may run effects twice in dev)
    exchanged.current = true;
    window.history.replaceState(null, '', RESET_UPDATE_PATH); // the code never lingers in history
    exchangeRecoveryCode(code)
      .then((r) => setPhase(r.ok ? 'ready' : 'expired'))
      .catch(() => setPhase('expired'));
  }, [code]);

  const done = state.status === 'done';
  return (
    <main className="login-wrap">
      <form className="login-card" action={action} data-field="reset-update">
        <h1 className="login-brand">
          <span className="topbar-mark" aria-hidden="true" />
          {NAME}
        </h1>
        <p className="login-sub">Choose a new password.</p>

        {phase === 'checking' && (
          <p className="login-ok" role="status" data-field="reset-checking">
            Checking your reset link…
          </p>
        )}
        {(phase === 'expired' || phase === 'no-session') && (
          <div className="login-err" role="alert" data-field="reset-link-problem">
            {phase === 'expired' ? LINK_EXPIRED : NO_RESET_SESSION}
          </div>
        )}
        {phase === 'ready' && done && (
          <p className="login-ok" role="status" data-field="reset-done">
            {state.message}
          </p>
        )}
        {phase === 'ready' && !done && (
          <>
            <label className="login-field">
              <span className="label">New password</span>
              <input type="password" name="password" autoComplete="new-password" required minLength={MIN_PASSWORD} maxLength={72} />
            </label>
            <label className="login-field">
              <span className="label">Repeat it</span>
              <input type="password" name="confirm" autoComplete="new-password" required minLength={MIN_PASSWORD} maxLength={72} />
            </label>
            {state.status === 'error' && (
              <div className="login-err" role="alert" data-field="reset-update-error">
                {state.message}
              </div>
            )}
            <button className="login-btn" type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save new password'}
            </button>
          </>
        )}
        <div className="login-foot faint">
          {done ? (
            <Link href="/" data-field="reset-continue">
              Continue to opportunities
            </Link>
          ) : (
            <Link href={RESET_REQUEST_PATH} data-field="reset-request-again">
              Request a new link
            </Link>
          )}
          {!done && <Link href="/login">Back to sign in</Link>}
        </div>
      </form>
    </main>
  );
}
