// components/ui/TopBar.tsx — the app's top bar: brand, the five primary destinations (one label set, NavLinks), market
// search (⌘K) and the user menu. Below 860px the destinations move to the BottomBar; search and the user menu stay, so
// sign-out is reachable at 375px.
import Link from 'next/link';
import { NAME } from '@/lib/brand.mjs';
import { MarketSearch } from '@/components/zones/MarketSearch';
import { NavLinks } from './NavLinks';
import { UserMenu } from './UserMenu';

export function TopBar({ userEmail }: { userEmail: string }) {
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
      <UserMenu email={userEmail} />
    </header>
  );
}
