// components/ui/UserMenu.tsx — the signed-in user's menu (VX P2-2: sign-out was 0px wide at 375). A native
// <details> disclosure, so it needs no client JS and works with the keyboard (Enter / Space on the summary) at every
// width: the summary is an initial in a circle (plus the email from 860px), the panel holds the full email and the
// sign-out form. Sign-out stays the plain <form action={signOut}> Server Action (FE P1-3): no browser Supabase client.
import { signOut } from '@/app/(app)/auth-actions';

export function UserMenu({ email }: { email: string }) {
  const initial = (email.trim()[0] ?? '?').toUpperCase();
  return (
    <details className="user-menu" data-field="user-menu">
      <summary className="user-menu-btn" aria-label={`Account menu, signed in as ${email}`}>
        <span className="user-menu-avatar" aria-hidden="true">
          {initial}
        </span>
        <span className="user-menu-email" aria-hidden="true">
          {email}
        </span>
        <span className="user-menu-caret" aria-hidden="true">
          ▾
        </span>
      </summary>
      <div className="user-menu-panel">
        <div className="user-menu-who">
          <span className="user-menu-label">Signed in as</span>
          <span className="user-menu-full" data-field="user-email">
            {email}
          </span>
        </div>
        <form action={signOut} className="user-menu-form">
          <button className="btn btn-neutral btn-block" type="submit" data-field="sign-out">
            Sign out
          </button>
        </form>
      </div>
    </details>
  );
}
