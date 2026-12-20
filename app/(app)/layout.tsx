// app/(app)/layout.tsx — the authenticated app shell (plan 10.4): skip link, top bar (brand, nav, search, user menu),
// the page as <main id="main">, and below 860px the bottom bar (same five destinations, with icons). The watchlist
// rail lives on /watchlist only. The auth gate is enforced in middleware.ts (unauth → /login before this renders); we
// also re-read the user server-side for the chrome, through the request-cached getSessionUser() so pages that need
// the user share this one read (FE P1-4). The alerts bell's unread count streams in its own <Suspense> (plan 6.2).
import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth/session';
import { SkipLink, MAIN_ID } from '@/components/ui/SkipLink';
import { TopBar } from '@/components/ui/TopBar';
import { BottomBar } from '@/components/ui/BottomBar';
import { KeyboardShortcuts } from '@/components/zones/KeyboardShortcuts';
import { AlertBell } from '@/components/ui/AlertBell';
import { AlertBellLive } from '@/components/alerts/AlertBellLive';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect('/login'); // defense-in-depth; middleware already guards

  return (
    <div className="app">
      <SkipLink />
      <KeyboardShortcuts />
      <TopBar
        userEmail={user.email}
        bell={
          <Suspense fallback={<AlertBell count={null} />}>
            <AlertBellLive />
          </Suspense>
        }
      />
      <main className="page" id={MAIN_ID} tabIndex={-1} data-zone="page">
        {children}
      </main>
      <BottomBar />
    </div>
  );
}
