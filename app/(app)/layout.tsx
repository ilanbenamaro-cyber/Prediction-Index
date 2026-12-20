// app/(app)/layout.tsx — the authenticated app shell (plan 10.4): components/shell/AppFrame.tsx (skip link, top bar,
// the page as <main id="main">, the disclaimer footer, the bottom bar below 860px). The watchlist rail lives on
// /watchlist only. The auth gate is enforced in middleware.ts (unauth → /login before this renders); we also re-read
// the user server-side for the chrome, through the request-cached getSessionUser() so pages that need the user share
// this one read (FE P1-4). The alerts bell's unread count streams in its own <Suspense> (plan 6.2).
import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth/session';
import { AppFrame } from '@/components/shell/AppFrame';
import { AlertBell } from '@/components/ui/AlertBell';
import { AlertBellLive } from '@/components/alerts/AlertBellLive';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect('/login'); // defense-in-depth; middleware already guards

  return (
    <AppFrame
      userEmail={user.email}
      bell={
        <Suspense fallback={<AlertBell count={null} />}>
          <AlertBellLive />
        </Suspense>
      }
    >
      {children}
    </AppFrame>
  );
}
