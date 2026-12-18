// app/(app)/layout.tsx — the authenticated app shell (D31): top bar (nav + search + user), the page, and on narrow
// screens a bottom nav bar. The watchlist rail is no longer global: it lives on /watchlist only. The auth gate is
// enforced in middleware.ts (unauth → /login before this renders); we also re-read the user server-side for the chrome,
// through the request-cached getSessionUser() so pages that need the user share this one read (FE P1-4).
import { redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth/session';
import { CommandBar, BottomBar } from '@/components/zones/CommandBar';
import { KeyboardShortcuts } from '@/components/zones/KeyboardShortcuts';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect('/login'); // defense-in-depth; middleware already guards

  return (
    <div className="app">
      <KeyboardShortcuts />
      <CommandBar userEmail={user.email} />
      <main className="page" data-zone="page">{children}</main>
      <BottomBar />
    </div>
  );
}
