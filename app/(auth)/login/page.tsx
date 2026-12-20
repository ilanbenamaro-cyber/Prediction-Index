'use client';
// app/(auth)/login/page.tsx — login-only shell (2c.1). Email+password against the
// invite-only Supabase Auth built in 2b. No public signup here — access is
// allowlist-gated; a signup / invite-acceptance form is the fast-follow.
// After sign-in the user goes to `?next=` (set by middleware for a deep link, FE P1-10) only when lib/safe-next.mjs
// accepts it as a same-origin path; anything else lands on `/`. `next` is read from window.location (not
// useSearchParams) so the form is always in the server HTML (no client-only bailout); the layout renders per request
// for the CSP nonce (PR 5.9).
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { mapLoginError } from '@/lib/login-errors.mjs';
import { safeNext } from '@/lib/safe-next.mjs';
import { NAME, TAGLINE } from '@/lib/brand.mjs';

const nextFromLocation = () => safeNext(new URLSearchParams(window.location.search).get('next'));

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signupHref, setSignupHref] = useState('/signup');
  useEffect(() => {
    const next = nextFromLocation();
    if (next !== '/') setSignupHref(`/signup?next=${encodeURIComponent(next)}`);
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const supabase = createClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      console.error('[login] sign-in failed', error);
      setError(mapLoginError(error));
      setBusy(false);
      return;
    }
    router.replace(nextFromLocation());
    router.refresh();
  }

  return (
    <main className="login-wrap">
      <form className="login-card" onSubmit={onSubmit}>
        <h1 className="login-brand">
          <span className="topbar-mark" aria-hidden="true" />
          {NAME}
        </h1>
        <p className="login-sub">
          {TAGLINE}.<span>Invite-only. Sign in to see today’s opportunities.</span>
        </p>

        <label className="login-field">
          <span className="label">Email</span>
          <input type="email" autoComplete="email" required value={email}
            onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="login-field">
          <span className="label">Password</span>
          <input type="password" autoComplete="current-password" required value={password}
            onChange={(e) => setPassword(e.target.value)} />
        </label>

        {error && <div className="login-err" role="alert" data-field="login-error">{error}</div>}

        <button className="login-btn" type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <div className="login-foot faint">
          <Link href="/reset-password" data-field="forgot-password">Forgot password?</Link>
          <span>Have an invite? <Link href={signupHref}>Accept it here</Link></span>
          <Link href="/how-it-works" data-field="how-it-works-link">How it works</Link>
        </div>
      </form>
    </main>
  );
}
