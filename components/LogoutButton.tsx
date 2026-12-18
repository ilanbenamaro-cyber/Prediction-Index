// components/LogoutButton.tsx — sign-out as a plain form posting to the signOut Server Action (FE P1-3). A Server
// Component: no client JS, no Supabase browser client in the layout bundle, and it works with JS disabled.
// The logout half of scripts/gates/verify-2c1-authgate.mjs / the browser flow proves the app re-protects afterwards.
import { signOut } from '@/app/(app)/auth-actions';

export function LogoutButton() {
  return (
    <form action={signOut} className="logout-form">
      <button className="logout-btn" type="submit">
        sign out
      </button>
      <style>{`
        .logout-form { display:inline; margin:0; }
        .logout-btn { background:transparent; border:none; color:var(--text-muted);
          padding:4px 0; font-family:var(--font-mono); font-size:var(--fs-micro);
          text-transform:uppercase; letter-spacing:var(--track-label); cursor:pointer;
          transition:color var(--t-fast) var(--ease); }
        .logout-btn:hover { color:var(--text); }
      `}</style>
    </form>
  );
}
