'use client';
// app/(auth)/signup/page.tsx — invite-acceptance / signup (Enh 6, extended by the
// self-service-invites design, migrations 0012-0014).
//
// Access is a THREE-PATH gate, evaluated server-side by the Before User Created auth
// hook + handle_new_user trigger — this form never decides access, it only submits:
//   1. allowlist match (operator override, unchanged)         → active org membership
//   2. single-use invite code (optional "code" field)         → solo account, no org
//   3. org join code (same field, different table)            → pending org membership
//   4. none of the above                                      → generic invite-only 403
// Three UI outcomes, all surfaced explicitly:
//   • rejected (any of the three code states, or the generic gate) → mapSignupError message;
//   • confirm-email ON (prod) → no session returned → "check your email to confirm";
//   • confirm-email OFF (dev) → a session is returned → straight into the app.
// Mirrors the login page (anon browser client, never the service-role key), including the same-origin `?next=`
// deep link after a signed-in signup (lib/safe-next.mjs, FE P1-10).
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { mapSignupError } from '@/lib/signup-errors.mjs';
import { safeNext } from '@/lib/safe-next.mjs';
import { NAME, TAGLINE } from '@/lib/brand.mjs';

function SignupForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = safeNext(searchParams.get('next'));
  const nextQuery = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState(() => searchParams.get('code') ?? '');
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false); // confirm-email posture (prod) → check inbox
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // URL hygiene (Opus F3): an org join code is a reusable secret. Once it has
    // pre-filled the field, strip it from the address bar so it doesn't linger in
    // browser history or get copy-pasted around with the URL.
    if (searchParams.get('code')) {
      window.history.replaceState(null, '', `/signup${nextQuery}`); // keep only the (validated) deep link
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const supabase = createClient();
    const trimmedCode = code.trim();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          display_name: name.trim(),
          // never store an empty invite_code key — an absent key means "no code
          // supplied" to the hook/trigger, distinct from an empty-string code.
          ...(trimmedCode ? { invite_code: trimmedCode } : {}),
        },
      },
    });
    if (error) {
      setError(mapSignupError(error.message));
      setBusy(false);
      return;
    }
    if (data.session) {
      // confirm-email OFF (dev) — the hook accepted + provisioned; we're signed in.
      router.replace(next);
      router.refresh();
      return;
    }
    // confirm-email ON (prod) — account created, awaiting email confirmation.
    setConfirm(true);
    setBusy(false);
  }

  return (
    <main className="login-wrap">
      <form className="login-card" onSubmit={onSubmit}>
        <h1 className="login-brand">
          <span className="topbar-mark" aria-hidden="true" />
          {NAME}
        </h1>
        <p className="login-sub">
          {TAGLINE}.<span>Accept your invite to create an account. Access is invite-only.</span>
        </p>

        {confirm ? (
          <div className="login-ok" role="status" data-field="signup-confirm">
            Account created. Check <b>{email}</b> for a confirmation link to finish signing in.
          </div>
        ) : (
          <>
            <label className="login-field">
              <span className="label">Name</span>
              <input type="text" required maxLength={80} autoComplete="name" data-field="signup-name"
                value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="login-field">
              <span className="label">Email</span>
              <input type="email" autoComplete="email" required value={email}
                onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label className="login-field">
              <span className="label">Password</span>
              <input type="password" autoComplete="new-password" required minLength={8} value={password}
                onChange={(e) => setPassword(e.target.value)} />
            </label>
            <label className="login-field">
              <span className="label">Invite or organization code · optional</span>
              <input type="text" autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX"
                data-field="signup-code" value={code}
                onChange={(e) => setCode(e.target.value)} />
            </label>

            {error && <div className="login-err" role="alert" data-field="signup-error">{error}</div>}

            <button className="login-btn" type="submit" disabled={busy}>
              {busy ? 'Creating account…' : 'Accept invite'}
            </button>
          </>
        )}

        <div className="login-foot faint">
          <span>Already have an account? <Link href={`/login${nextQuery}`}>Sign in</Link></span>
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
        .login-field input[data-field="signup-code"] { text-transform:uppercase; letter-spacing:0.5px; }
        .login-err { color:var(--neg); font-size:var(--fs-12); }
        .login-ok { color:var(--text); font-size:var(--fs-12); line-height:var(--lh-prose);
          background:var(--bg); border:1px solid var(--border); border-radius:var(--radius-sm); padding:11px; }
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

export default function SignupPage() {
  return (
    <Suspense fallback={null}>
      <SignupForm />
    </Suspense>
  );
}
