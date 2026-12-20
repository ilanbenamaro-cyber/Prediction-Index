'use client';
// app/(auth)/login/page.tsx — login-only shell (2c.1). Email+password against the
// invite-only Supabase Auth built in 2b. No public signup here — access is
// allowlist-gated; a signup / invite-acceptance form is the fast-follow.
// After sign-in the user goes to `?next=` (set by middleware for a deep link, FE P1-10) only when lib/safe-next.mjs
// accepts it as a same-origin path; anything else lands on `/`. `next` is read from window.location (not
// useSearchParams) so the page stays statically prerendered with the form in its HTML.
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
          <span>Have an invite? <Link href={signupHref}>Accept it here</Link></span>
          <Link href="/how-it-works" data-field="how-it-works-link">How it works</Link>
        </div>
      </form>

      <style>{`
        .login-wrap { display:flex; align-items:center; justify-content:center; min-height:100vh; padding:24px 16px; }
        .login-card { width:100%; max-width:360px; background:var(--surface-1); border:1px solid var(--border);
          border-radius:var(--radius); padding:28px 26px; display:flex; flex-direction:column; gap:14px; }
        .login-brand { display:flex; align-items:center; gap:var(--sp-2); margin:0; font-size:var(--fs-21); font-weight:600;
          line-height:var(--lh-tight); color:var(--text); }
        .login-brand .topbar-mark { flex:0 0 auto; }
        .login-sub { margin:-6px 0 6px; color:var(--text-2); font-size:var(--fs-body); line-height:var(--lh-data); }
        .login-sub span { display:block; color:var(--text-3); font-size:var(--fs-12); }
        .login-field { display:flex; flex-direction:column; gap:5px; }
        .login-field input { background:var(--bg); border:1px solid var(--border-input); color:var(--text);
          border-radius:var(--radius-sm); padding:9px 11px; font-size:var(--fs-body); font-family:var(--font-mono); }
        .login-field input:focus { border-color:var(--focus); }
        .login-err { color:var(--neg); font-size:var(--fs-12); }
        .login-btn { margin-top:6px; background:var(--info); color:var(--bg); border:none;
          border-radius:var(--radius-sm); padding:10px; font-size:var(--fs-body); font-weight:600;
          cursor:pointer; transition:opacity var(--dur-state) var(--ease); }
        .login-btn:disabled { opacity:0.6; cursor:default; }
        .login-foot { font-size:var(--fs-12); text-align:center; margin-top:2px; display:flex; flex-direction:column; align-items:center; gap:var(--sp-1); }
        .login-foot a { display:inline-flex; align-items:center; min-height:var(--target-min); }
      `}</style>
    </main>
  );
}
