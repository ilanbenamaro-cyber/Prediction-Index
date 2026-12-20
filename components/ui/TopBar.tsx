// components/ui/TopBar.tsx — the app's top bar: brand, the five primary destinations (one label set, NavLinks), market
// search (⌘K), the alerts bell (plan 6.2; the layout passes it, streamed) and the user menu. Below 860px the
// destinations move to the BottomBar; search, the bell and the user menu stay, so sign-out is reachable at 375px.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { NAME } from '@/lib/brand.mjs';
import { MarketSearch } from '@/components/zones/MarketSearch';
import { NavLinks } from './NavLinks';
import { UserMenu } from './UserMenu';

export function TopBar({ userEmail, bell }: { userEmail: string; bell?: ReactNode }) {
  return (
    <header className="topbar" data-field="topbar">
      <Link href="/" className="topbar-brand" aria-label={`${NAME} home`}>
        <span className="topbar-mark" aria-hidden="true" />
        <span className="topbar-name">{NAME}</span>
      </Link>
      <NavLinks variant="top" />
      <div className="topbar-search">
        <MarketSearch />
      </div>
      {bell}
      <UserMenu email={userEmail} />
    </header>
  );
}
