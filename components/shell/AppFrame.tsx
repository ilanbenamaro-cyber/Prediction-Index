// components/shell/AppFrame.tsx — the signed-in app frame (plan 10.4): skip link, top bar (brand, nav, search, the bell
// the caller passes, user menu), the page as <main id="main">, the disclaimer footer (plan 6.1: every page), and below
// 860px the bottom bar. Server component. app/(app)/layout.tsx and app/(record)/layout.tsx render it for a member with
// the streamed bell; the UI gallery renders it with a fixture email, a fixture bell and its fixture search route.
import type { ReactNode } from 'react';
import { SkipLink, MAIN_ID } from '@/components/ui/SkipLink';
import { TopBar } from '@/components/ui/TopBar';
import { BottomBar } from '@/components/ui/BottomBar';
import { KeyboardShortcuts } from '@/components/zones/KeyboardShortcuts';
import { SiteFooter } from '@/components/public/SiteFooter';

export function AppFrame({ userEmail, bell, searchEndpoint, children }: { userEmail: string; bell: ReactNode; searchEndpoint?: string; children: ReactNode }) {
  return (
    <div className="app">
      <SkipLink />
      <KeyboardShortcuts />
      <TopBar userEmail={userEmail} bell={bell} searchEndpoint={searchEndpoint} />
      <main className="page" id={MAIN_ID} tabIndex={-1} data-zone="page">
        {children}
      </main>
      <SiteFooter />
      <BottomBar />
    </div>
  );
}
